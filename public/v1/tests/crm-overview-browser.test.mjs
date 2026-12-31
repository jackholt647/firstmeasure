import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { placeTestViews } from './helpers/crm-test-views.mjs';

// The CRM Overview layout (docs/architecture/crm-overview.md) in a real browser against the real server: the layout
// switch, the default arrangement, a widget's three-dot menu, the pipeline's card and the narrow panel. The server here
// may not have /map yet: the pipeline then draws from the /query stage groups and never shows an error.
// node --experimental-sqlite --import tsx --test tests/crm-overview-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://crm.test';
const SHOTS = process.env.CRM_SCREENSHOTS || '';
let app = null, storageRoot = '', session = null, orgId = '', userId = '';
// Real three- and four-digit counts on the sales pipeline's stages (the widths test); the demo's own data stays as it is.
let bigCounts = false;
/** How many lead sources the boards' map carries (withHandoffs), and what they add up to. */
let SOURCE_COUNT = 8, sourceTotal = 0;
/** Edit mode in the harness's map: `editable`, two parallel stages, stages the stubbed stage writer added; its calls.
 * handoffs: how many hand-off boards the sales pipeline has (3 without extra exits). */
const EDIT = { editable: false, parallel: false, added: [], calls: [], handoffs: 3, fail: '', revision: 5, restores: [], restoreFail: '', impact: null, links: false, deepSource: false };
/**
 * The Pipeline widget's "Open hand-offs" choice, through its ⋯ menu (a section like Style and Size); returns the
 * section's items as [label, hint].
 */
async function pickOpen(page, TILE, value){
  await page.locator(`${TILE} [data-fmd-menu]`).click();
  await page.waitForSelector('.fmd-menu [data-fmd-pick]');
  const items = await page.locator('.fmd-menu [data-fmd-pick]').evaluateAll((list) => list.map((b) => [b.querySelector('span').textContent, b.querySelector('.fmd-hint')?.textContent || '']));
  assert.equal(await page.locator('.fmd-menu [data-fmd-settings]').count(), 0, 'no Settings… panel for this');
  await page.locator(`.fmd-menu [data-fmd-pick="0|${['auto', 'right', 'below'].indexOf(value)}"]`).click();
  await page.waitForSelector('.fmd-menu', { state: 'detached', timeout: 3000 });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(700);
  return items;
}

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-crm-overview-browser-'));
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
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_crm_ov_${suffix}`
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

async function seed() {
  const base = `/v1/crm/organizations/${orgId}`;
  await inject('POST', `${base}/presets/apply`, { industry: 'roofing', employees: 30, capabilities: true });
  // Views of the leads in every layout, whatever the default views are.
  await placeTestViews(orgId);
  const { receiveLead } = await import('../leads/receive.js');
  const { drainWorkEvents } = await import('../work/engine.js');
  const { updateProjectData } = await import('../platform/project_document_mutation.js');
  const leads = [['Maria Gonzalez', 'insurance_roof_sale'], ['James Whitfield', 'insurance_roof_sale'], ['Priya Shah', 'sales_pipeline'], ['Tom Becker', ''], ['Alicia Moreno', 'sales_pipeline'], ['Greg Olsen', ''], ['Hannah Lee', 'insurance_roof_sale'], ['Robert King', 'sales_pipeline']];
  for (const [index, [name, scope]] of leads.entries()) {
    const projectId = `crm_ov_${index + 1}`;
    const [first, ...rest] = name.split(' ');
    await receiveLead(orgId, { project_id: projectId, source: { kind: 'web_form' }, address: `${100 + index} Oak St`, title: `${100 + index} Oak St`, contacts: [{ name, first_name: first, last_name: rest.join(' '), phone: `555-02${String(index).padStart(2, '0')}-${2000 + index * 37}`, email: `${first.toLowerCase()}@example.test` }] });
    await drainWorkEvents();
    if (scope && scope !== 'sales_pipeline') await inject('POST', `/v1/scopes/organizations/${orgId}/projects/${projectId}/scopes`, { template_id: scope }).catch(() => null);
    if (index % 3 === 1) await updateProjectData(orgId, projectId, (data) => ({ ...data, proposals: [{ proposal_id: `prop_${index}`, status: 'sent', total_cents: 1_200_000 + index * 50_000 }] }));
  }
  await drainWorkEvents();
  // Two referral partners on the preset's Partner stage board (crm-overview.md, "Contact boards").
  const { createContact } = await import('../contacts/records.js');
  for (const [name, stage] of [['Rita Realtor', 'new_partner'], ['Ian Insurance', 'referring']]) {
    const [first, ...rest] = name.split(' ');
    await createContact(orgId, { name, first_name: first, last_name: rest.join(' '), tags: ['referral_partner'], custom_field_values: { partner_stage: stage } });
  }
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

/**
 * The roofing preset's sales pipeline hands off to "the scopes sold on the proposal", which names no one pipeline, so
 * the map's answer gets two named hand-offs (from the last stage, and from the first one partway through) and the
 * pipelines they open, as `linked` (the server half is tests/crm-map.test.ts).
 */
function withHandoffs(raw) {
  const map = JSON.parse(raw);
  const scope = (map.pipelines || []).find((p) => p.kind === 'scope' && p.stages.length > 1);
  if (!scope) return raw;
  // Edit mode (EDIT): who may edit, two stages in one column, and the stages the stubbed writer added.
  scope.editable = !!EDIT.editable;
  scope.revision = EDIT.revision;
  if (EDIT.parallel && scope.stages.length > 3) scope.stages[2].column = scope.stages[1].column;
  for (const add of EDIT.added) {
    const at = scope.stages.findIndex((s) => s.id === add.after);
    const col = Number(scope.stages[at]?.column) || 0;
    if (add.op !== 'add_parallel') scope.stages.forEach((s) => { if (Number(s.column) > col) s.column = Number(s.column) + 1; });
    scope.stages.splice(at + 1, 0, { ...scope.stages[at], id: add.id, title: add.title, column: add.op !== 'add_parallel' ? col + 1 : col, count: 0, automation_list: [], automations: { total: 0, by_topic: {} } });
  }
  const linked = (id, label, titles) => ({
    id: `pipeline:${id}`, kind: 'scope', label, template_id: id,
    stages: titles.map((title, i) => ({ id: `${id}:s${i}`, title, color: ['#2563eb', '#7c3aed', '#059669'][i % 3], column: i, count: 0, value_cents: 0, avg_days_in_stage: null, automations: { total: i ? 0 : 1, by_topic: i ? {} : { messages: 1 } }, depends_on: i ? [`${id}:s${i - 1}`] : [] })),
    edges: titles.slice(1).map((_, i) => ({ from: `${id}:s${i}`, to: `${id}:s${i + 1}`, kind: 'order', refs: [], label: '' })),
    exits: [{ from: `${id}:s${titles.length - 1}`, to: { kind: 'won', label: 'Done' }, refs: [], label: 'Done' }]
  });
  scope.exits.push({ from: scope.stages[scope.stages.length - 1].id, to: { kind: 'pipeline', id: 'test_install', label: 'Starts “Install”' }, refs: [], label: 'Starts Install' });
  scope.exits.push({ from: scope.stages[0].id, to: { kind: 'pipeline', id: 'test_service', label: 'Starts “Service”' }, refs: [], label: 'Starts Service' });
  for (let i = 3; i < EDIT.handoffs; i++) scope.exits.push({ from: scope.stages[scope.stages.length - 1].id, to: { kind: 'pipeline', id: `test_extra${i}`, label: `Starts “Extra ${i}”` }, refs: [], label: `Starts Extra ${i}` });
  // The Lost lane (the server half is tests/crm-map.test.ts): an automated "lost" exit, which the lane replaces as a
  // pill, and the last 30 days' losses by stage. Used as the server sends it once it does.
  scope.exits.push({ from: scope.stages[0].id, to: { kind: 'lost', label: 'Lost' }, refs: ['test:marks-lost'], label: 'Lost' });
  if (!Number(scope.lost?.total)) scope.lost = { window_days: 30, total: 5, value_cents: 1250000, by_stage: [{ stage_id: scope.stages[0].id, count: 3 }, { stage_id: scope.stages[1].id, count: 2 }], reasons: [{ label: 'Went with another company', count: 3 }, { label: 'Price', count: 2 }], refs: [] };
  // Won and lost in the window, as the server counts them from the records (the Summary must show the same).
  // The won stage (Signed), as the server sends it: won_stage_id, `won` on that stage, no Won outcome, and Lost reached
  // from the stages before it.
  // Many sources (as a real intake has, SOURCE_COUNT in all, two routes): they go to one line, then group by route,
  // then "+N more", before the pipeline has to scroll.
  if (Array.isArray(scope.sources) && scope.sources.length) {
    const first = scope.sources[0], names = ['Referral', 'Google', 'Angi', 'Door knocking', 'Facebook', 'Google LSA', 'Yard sign', 'Home show', 'Mailer', 'Radio', 'Nextdoor', 'Yelp', 'Thumbtack', 'Billboard'];
    scope.sources.length = Math.min(scope.sources.length, SOURCE_COUNT);
    for (let i = 0; scope.sources.length < SOURCE_COUNT; i++) scope.sources.push({ ...first, kind: 'catalog', id: `test${i}`, label: names[i % names.length], count: i + 1, routed: i % 3 === 0 ? !first.routed : !!first.routed });
    sourceTotal = scope.sources.reduce((n, s) => n + (Number(s.count) || 0), 0);
    // GP-673: two sources that skip the first stage (Door knocking straight to Appointment).
    if (EDIT.deepSource) for (const s of scope.sources.slice(-2)) s.to = { kind: 'stage', id: scope.stages[1].id, label: scope.stages[1].title };
  }
  const signed = scope.stages[scope.stages.length - 1], before = scope.stages.slice(0, -1).map((x) => x.id);
  scope.won_stage_id = signed.id;
  signed.won = { count_30d: 4, value_cents: 0 };
  scope.outcomes = (Array.isArray(scope.outcomes) ? scope.outcomes : []).filter((o) => o.kind !== 'won');
  const lostOut = scope.outcomes.find((o) => o.kind === 'lost');
  if (lostOut) Object.assign(lostOut, { count: Number(lostOut.count) || 5, from: before, auto_from: (lostOut.auto_from || []).filter((f) => before.includes(f)) });
  // Lost as a movement rule makes it (docs/architecture/crm-overview.md "Movement rules"): from every stage before
  // Signed, the rule's ref on each arrow, the rule listed on the board.
  else {
    const rule = { ref: 'test:rule-lost', title: 'Lost before Signed', when: 'Can come from every stage before “Signed”', then: ['Refuses a move to Lost from any other stage'], phase: 'enter', source: 'movement_rule', trigger: { kind: 'rule', event: 'movement', label: '' }, topic: 'pipeline', enabled: true, edit: { where: 'project_scopes' } };
    scope.outcomes.push({ id: `${scope.id}>lost`, kind: 'lost', label: 'Lost', count: 5, value_cents: 0, from: before, auto_from: [], from_refs: Object.fromEntries(before.map((f) => [f, [rule.ref]])), refs: [rule.ref], automation_list: [rule], window_days: 30 });
  }
  if (bigCounts) scope.stages.forEach((st, i) => { st.count = [150, 1240, 87, 312, 64, 9][i % 6]; st.value_cents = st.count * 1_450_000; st.avg_days_in_stage = 3 + i; st.automations = { total: 3 + i, by_topic: { messages: 2, tasks: 1 + i } }; });
  // A chain: Install hands off to Warranty, and Warranty back to the sales pipeline (already shown: a plain pill).
  const install = Object.assign(linked('test_install', 'Install', ['Order', 'Install', 'Inspect']), { color: '#dc2626', icon: 'fa-house-chimney' }), warranty = linked('test_warranty', 'Warranty', ['Registered', 'Claim']);
  install.exits.push({ from: install.stages[2].id, to: { kind: 'pipeline', id: 'test_warranty', label: 'Starts “Warranty”' }, refs: [], label: 'Starts Warranty' });
  warranty.exits.push({ from: warranty.stages[1].id, to: { kind: 'pipeline', id: scope.template_id, label: 'Starts “Sales”' }, refs: [], label: 'Starts Sales' });
  // EDIT.links: the Install hand-off as the server sends it, with where its pipeline ends on this map (`exits`: Service,
  // Lost), and Install's own ends to match (a hand-off to Service, a lost exit).
  if (EDIT.links) {
    const lostId = (scope.outcomes.find((o) => o.kind === 'lost') || {}).id || 'lost';
    scope.outcomes.push({ id: 'oc_install', kind: 'pipeline', pipeline_id: 'test_install', label: 'Starts “Install”', count: 2, value_cents: 0, from: [scope.stages[scope.stages.length - 1].id], auto_from: [], refs: [], automation_list: [],
      exits: [{ to: { kind: 'outcome', id: 'pipeline:test_service' }, via: 'handoff', label: 'Service' }, { to: { kind: 'outcome', id: lostId }, via: 'lost', label: 'Lost' }] });
    install.exits.push({ from: install.stages[1].id, to: { kind: 'pipeline', id: 'test_service', label: 'Starts “Service”' }, refs: [], label: 'Starts Service' });
    install.exits.push({ from: install.stages[0].id, to: { kind: 'lost', label: 'Lost' }, refs: [], label: 'Lost' });
  }
  map.linked = [...(map.linked || []), install, linked('test_service', 'Service', ['Visit', 'Report']), warranty];
  return JSON.stringify(map);
}

/** boards: false (the default) blocks the flow router, so the pipeline draws its compact tiles (crm/overview.js). */
async function openPage(browser, viewport, harness = HARNESS, { boards = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: harness.replaceAll('__ORG__', orgId) });
    // The stage writer (crm/overview.js stageWrite, the server's is tests/crm-map.test.ts), stubbed: 3 leads are
    // running the pipeline; a write adds the stage.
    if (/\/pipelines\/[^/]+\/instances$/.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, open: 3, instances: [{ title: 'Lead A' }, { title: 'Lead B' }, { title: 'Lead C' }] }) });
    // What removing a stage touches (crm/stage-removal.ts stageImpact), stubbed: EDIT.impact, else 2 leads, an automation,
    // the next stage following it and a view of the person's own naming it.
    if (/\/pipelines\/[^/]+\/stages\/[^/]+\/impact$/.test(url.pathname)) {
      const stageId = decodeURIComponent(url.pathname.split('/').at(-2));
      const impact = EDIT.impact || { revision: EDIT.revision, stage: { stage_id: stageId, title: 'X' }, last_stage: false,
        leads: { count: 2, items: [], options: ['move', 'leave', 'lost'] }, automations: { count: 1, items: [{ title: 'Remove from call lists' }], options: ['move', 'delete'] },
        arrows: { into: [], out: [{ stage_id: 'next', title: 'Next stage' }], reconnect: [{ stage_id: 'next', depends_on: [] }], options: ['reconnect', 'pick'] },
        inbound: { count: 0, items: [], options: ['retarget', 'delete'] }, references: { count: 1, items: [{ kind: 'view', id: 'v1', name: 'My leads', fixable: true }] },
        parallel_siblings: [], needs_choices: ['leads', 'automations'] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, impact }) });
    }
    if (/\/pipelines\/[^/]+\/stages$/.test(url.pathname)) {
      const body = JSON.parse(request.postData() || '{}'); EDIT.calls.push({ ...body, template: url.pathname.split('/').at(-2) });
      // EDIT.fail: the next write fails with that code (the server's error shape), once.
      if (EDIT.fail) { const code = EDIT.fail; EDIT.fail = ''; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ statusCode: 409, code, error: 'Conflict', message: 'POST /v1/crm/… 409 raw detail', details: { revision: 9 } }) }); }
      if (/^insert_|^add_parallel$/.test(body.op)) EDIT.added.push({ op: body.op, after: body.stage_id, id: `test:new${EDIT.added.length}`, title: body.title });
      EDIT.revision++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, stage_id: 'x', revision: EDIT.revision }) });
    }
    // A pipeline's versions (crm/pipeline-history.ts), stubbed: the current one and two before it.
    if (/\/pipelines\/[^/]+\/versions$/.test(url.pathname)) {
      const v = (n, changes, name) => ({ version: n, at: '2026-12-15T10:0' + (n % 10) + ':00Z', author_user_id: name ? 'u1' : '', author_name: name || '', by: name ? 'person' : 'system', changes });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, current: EDIT.revision, versions: [v(EDIT.revision, ['Renamed stage “New Lead” to “First touch”'], 'Jack Holt'), v(EDIT.revision - 1, ['Added stage “Survey”'], 'Jack Holt'), v(EDIT.revision - 2, ['Created'])] }) });
    }
    // Restoring a version (undo and redo): a new version; EDIT.restoreFail refuses the next one with that code.
    if (/\/pipelines\/[^/]+\/restore$/.test(url.pathname)) {
      const body = JSON.parse(request.postData() || '{}'); EDIT.restores.push(body);
      if (EDIT.restoreFail) { const code = EDIT.restoreFail; EDIT.restoreFail = ''; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ statusCode: 409, code, error: 'Conflict', message: 'changed' }) }); }
      EDIT.revision++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revision: EDIT.revision, restored_from: body.version }) });
    }
    if (url.pathname.startsWith('/v1/')) {
      const started = Date.now();
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'crm.test' } });
      if (process.env.CRM_TIMING) console.log('TIMING', request.method(), url.pathname, response.statusCode, Date.now() - started, 'ms');
      if (response.statusCode >= 400) console.log('API', request.method(), url.pathname + url.search, response.statusCode, response.body.slice(0, 400));
      const body = url.pathname.endsWith('/map') && response.statusCode < 400 ? withHandoffs(response.body) : response.body;
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body });
    }
    if (!boards && url.pathname.endsWith('/libraries/apps/crm/flow-router.js')) return route.fulfill({ status: 404, body: '' });
    try { const body = await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))); return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/harness.html`);
  await page.waitForSelector('.crm-rail', { state: 'attached', timeout: 20000 });
  await page.waitForSelector('.crm-content table, .crm-content .crm-empty, .crm-content .crm-board, .crm-content.crm-ov-host', { timeout: 20000 });
  return { context, page, errors };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
/**
 * In the page: every straight piece of the phone layout's lines (M/H/V paths) that passes through a board, more than
 * 2 px inside it (a line may start at a board's edge and end at its arrowhead). GP-669.
 */
function phoneLinesThroughBoards(T){
  const phone = document.querySelector(T).querySelector('.crm-ov-phone'), o = phone.querySelector('.crm-ov-arrows').getBoundingClientRect();
  const boards = [...phone.querySelectorAll('[data-ov-board]')].map((el) => { const r = el.getBoundingClientRect(); return { key: el.dataset.ovBoard, l: r.left - o.left + 2, r: r.right - o.left - 2, t: r.top - o.top + 2, b: r.bottom - o.top - 2 }; });
  const through = [], lines = [...phone.querySelectorAll('.crm-ov-arrows .crm-ov-pline')];
  for (const path of lines) {
    let x = 0, y = 0;
    for (const [, op, a, b] of path.getAttribute('d').matchAll(/([MHV])\s*(-?[\d.]+)(?:[ ,]+(-?[\d.]+))?/g)) {
      const nx = op === 'V' ? x : Number(a), ny = op === 'M' ? Number(b) : op === 'V' ? Number(a) : y;
      if (op !== 'M') {
        for (const bd of boards) {
          if (Math.max(x, nx) > bd.l && Math.min(x, nx) < bd.r && Math.max(y, ny) > bd.t && Math.min(y, ny) < bd.b) through.push(`${path.getAttribute('class')} ${op}${x},${y}->${nx},${ny} through ${bd.key}`);
        }
      }
      x = nx; y = ny;
    }
  }
  // The seam between levels runs across the page, never down it.
  // With room on both sides (GP-672): more than between two rows of one pipeline.
  const room = (el) => { const r = el.getBoundingClientRect(), a = el.previousElementSibling?.getBoundingClientRect(), b = el.nextElementSibling?.getBoundingClientRect(); return !!a && !!b && r.top - a.bottom >= 36 && b.top - r.bottom >= 36; };
  const seams = [...phone.querySelectorAll(':scope > .crm-ov-seam')].map((el) => [el.getBoundingClientRect(), room(el)]).map(([r, roomy]) => [Math.round(r.width) > 100, Math.round(r.height) <= 2, roomy]);
  return { lines: lines.length, carry: lines.filter((l) => l.classList.contains('is-carry')).length, through, seams };
}
/** The pipeline widget alone (it may sit below the fold at a narrow width). */
async function shotTile(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.locator('.fmd-tile[data-kind="pipeline"]').screenshot({ path: path.join(SHOTS, `${name}.png`) });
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
const tiles = (page) => page.locator('.fmd-tile').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { kind: el.dataset.kind, span: el.dataset.span, style: el.dataset.style, top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }; }));

test('the CRM overview: layout switch, default arrangement, widget menu, stage card and a narrow panel', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1280, height: 900 });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    // Overview comes first, then List, Board, Pipeline (GP-717), Tiles and Map.
    assert.deepEqual(await page.locator('.crm-head .crm-seg [data-layout]').evaluateAll((els) => els.map((el) => el.dataset.layout)), ['board', 'overview', 'list', 'pipeline', 'tiles', 'map']);
    // One header row: the title, search, the layout switch, Actions, Edit view (everything a view is, GP-774).
    const row = await page.evaluate(() => ['.crm-view-pick', '.crm-head > .crm-search', '.crm-head .crm-seg', '[data-crm-actions] button', '.crm-head [data-edit-view]'].map((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [sel, Math.round(r.left), Math.round(r.top + r.height / 2)]; }));
    assert.ok(row.every(([, , mid]) => Math.abs(mid - row[0][2]) <= 4), `one row: ${JSON.stringify(row)}`);
    assert.ok(row.every(([, left], i) => i === 0 || left > row[i - 1][1]), `in order: ${JSON.stringify(row)}`);
    assert.equal(await page.locator('.crm-filterbar, .crm-chips').count(), 0, 'no second row of filters');
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    assert.equal(await page.locator('.crm-head [data-layout="overview"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.crm-savebar').isVisible(), false, 'switching the layout is not a change to save (GP-722)');
    // The default arrangement: pipeline (board), schedule (timeline), then summary and list sharing a row.
    let laid = await tiles(page);
    // The schedule widget's style is its own (overview-schedule.js).
    assert.deepEqual(laid.map((t) => [t.kind, t.span, t.kind === 'schedule' ? '' : t.style]), [['pipeline', '12', 'board'], ['schedule', '12', ''], ['summary', '6', 'stats'], ['list', '6', 'compact']]);
    assert.equal(laid[2].top, laid[3].top, 'summary and list share a row');
    assert.ok(laid[2].left < laid[3].left, 'summary on the left');
    assert.ok(laid[0].width > laid[2].width * 1.8, 'the pipeline is full width');
    assert.ok(Math.abs(laid[2].height - laid[3].height) <= 1, `the halves of a row are one height: ${laid[2].height}, ${laid[3].height}`);
    // The board's stage columns fill the widget's width.
    const fill = await page.locator('.fmd-tile[data-kind="pipeline"]').evaluate((tile) => { const body = tile.querySelector('.crm-ov-board').getBoundingClientRect(), cols = [...tile.querySelectorAll('.crm-ov-col, .crm-ov-exits, .crm-ov-entry')].map((c) => c.getBoundingClientRect()); return (Math.max(...cols.map((c) => c.right)) - body.left) / body.width; });
    assert.ok(fill > 0.9, `the stage columns fill the width: ${fill}`);
    assert.ok(await page.locator('.crm-ov-stage').count() >= 2, 'stages from the stage groups');
    assert.equal(await page.locator('.fmd-tile .crm-ov-stat').count() >= 3, true, 'the summary shows numbers');
    assert.ok(await page.locator('.crm-ov-row').count() >= 1, 'the list shows rows');
    await shot(page, 'ov-01-default');

    // The full-screen pipeline (GP-717): the pipeline widget alone over the whole view, no card, title, size or edit
    // mode; its style is the view's own (definition.pipeline), and the overview's widgets are untouched.
    await page.locator('.crm-head [data-layout="pipeline"]').click();
    await page.waitForSelector('.crm-ov-full .fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    const full = await page.evaluate(() => {
      const content = document.querySelector('.crm-content').getBoundingClientRect(), tile = document.querySelector('.crm-ov-full .fmd-tile');
      return { tiles: document.querySelectorAll('.fmd-tile').length, height: tile.getBoundingClientRect().height / content.height, border: getComputedStyle(tile).borderTopWidth, title: getComputedStyle(tile.querySelector('h3')).display };
    });
    assert.deepEqual([full.tiles, full.border, full.title], [1, '0px', 'none']);
    assert.ok(full.height > 0.85, `the pipeline fills the view: ${full.height}`);
    await page.locator('.crm-ov-full [data-fmd-menu]').click();
    assert.equal(await page.locator('.fmd-menu [data-fmd-span], .fmd-menu [data-fmd-minimize], .fmd-menu [data-fmd-edit], .fmd-menu [data-fmd-remove-item]').count(), 0, 'no widget size, minimize, edit layout or remove');
    await page.locator('.fmd-menu [data-fmd-style="flowchart"]').click();
    await page.waitForSelector('.crm-ov-full .fmd-tile[data-style="flowchart"]');
    await shot(page, 'ov-01b-pipeline-layout');
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.crm-ov:not(.crm-ov-full) .fmd-tile[data-kind="schedule"]', { timeout: 20000 });
    await settle(page);
    assert.deepEqual((await tiles(page)).map((t) => [t.kind, t.kind === 'schedule' ? '' : t.style]), [['pipeline', 'board'], ['schedule', ''], ['summary', 'stats'], ['list', 'compact']], "the pipeline layout's style is its own");

    // The Lost lane: along the bottom of the board, each stage's count under its column, no "lost" pill.
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] [data-ov-lane=""] [data-ov-lost-stage]', { timeout: 20000 });
    const lane = await page.locator('.fmd-tile[data-kind="pipeline"]').evaluate((tile) => {
      const board = tile.querySelector('.crm-ov-board').getBoundingClientRect(), strip = tile.querySelector('[data-ov-lane=""]')?.getBoundingClientRect();
      const counts = [...tile.querySelectorAll('[data-ov-lost-stage]')].map((b) => {
        const r = b.getBoundingClientRect(), stage = tile.querySelector(`[data-ov-stage="${CSS.escape(b.dataset.ovLostStage)}"]`).getBoundingClientRect();
        return { n: b.textContent.trim(), under: r.left >= stage.left - 1 && r.right <= stage.right + 1 && r.top >= stage.bottom };
      });
      const label = tile.querySelector('[data-ov-lost=""]');
      return { strip: !!strip && strip.bottom <= board.bottom && strip.top > board.top + board.height / 2, counts, label: label?.innerText.replace(/\s+/g, ' ').trim(), cut: label ? label.scrollWidth > label.clientWidth + 1 : true, pills: tile.querySelectorAll('[data-ov-exit^="lost:"]').length };
    });
    assert.deepEqual(lane, { strip: true, counts: [{ n: '3', under: true }, { n: '2', under: true }], label: 'Lost · last 30 days 5', cut: false, pills: 0 }, `the Lost lane: ${JSON.stringify(lane)}`);
    assert.equal(await page.locator(".crm-ov-lost-n i.fa-xmark").count(), 2, "each count is marked with a small ✕, not a minus sign");
    // No popup cards on hover (Jack, 2026-12-15: they only repeated the board); hover still emphasizes.
    await page.locator('[data-ov-lost=""]').hover();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fmd-layer .fmd-pop, .crm-ov-card').count(), 0, 'no hover card on the Lost lane');
    await page.mouse.move(2, 2);

    // A stage: hover pops nothing; a click narrows the list widget to its rows.
    const stage = page.locator('.crm-ov-stage').first();
    const stageTitle = (await stage.locator('.crm-ov-stage-title').innerText()).trim();
    await stage.hover();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fmd-layer .fmd-pop, .crm-ov-card').count(), 0, 'no hover card on a stage');
    await shot(page, 'ov-02-stage-hover');
    await stage.click();
    await page.waitForSelector('.crm-ov-focus');
    assert.ok((await page.locator('.crm-ov-focus').innerText()).includes(stageTitle), 'the list shows that stage');
    await page.locator('[data-ov-clear-focus]').click();
    await page.waitForFunction(() => !document.querySelector('.crm-ov-focus'));
    await page.mouse.move(2, 2);

    // A hand-off to another pipeline opens it after this one: two boards with a seam, one open at a time.
    const before = await page.locator('.fmd-tile[data-kind="pipeline"] .crm-ov-stage').count();
    const exitsBefore = await page.locator('.fmd-tile[data-kind="pipeline"] .crm-ov-exits:not(.is-linked) [data-ov-exit]').count();
    const expanders = page.locator('.fmd-tile[data-kind="pipeline"] [data-ov-expand]');
    assert.ok(await expanders.count() >= 1, 'the sales pipeline hands off to another pipeline');
    await expanders.first().click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] [data-ov-seam]');
    const opened = await page.locator('.fmd-tile[data-kind="pipeline"]').evaluate((tile) => {
      const seam = tile.querySelector('[data-ov-seam]').getBoundingClientRect();
      const linked = [...tile.querySelectorAll('.crm-ov-col.is-linked')].map((c) => c.getBoundingClientRect().left);
      const own = [...tile.querySelectorAll('.crm-ov-col:not(.is-linked)')].map((c) => c.getBoundingClientRect().right);
      return { seams: tile.querySelectorAll('[data-ov-seam]').length, linked: linked.length, after: linked.every((l) => l > seam.left), before: own.every((r) => r < seam.left) };
    });
    assert.deepEqual(opened, { seams: 1, linked: opened.linked, after: true, before: true }, `the opened pipeline sits after the seam: ${JSON.stringify(opened)}`);
    assert.ok(opened.linked >= 1 && await page.locator('.fmd-tile[data-kind="pipeline"] .crm-ov-stage').count() > before, 'its stages are drawn');
    await page.waitForSelector('.crm-ov-board.is-open .crm-ov-edge.is-handoff', { state: 'attached', timeout: 5000 });
    // Every exit stays in the list, drawn the same way; the open one is selected and its » closes it.
    const pills = await page.locator('.fmd-tile[data-kind="pipeline"]').evaluate((tile) => ({
      exits: tile.querySelectorAll('.crm-ov-exits:not(.is-linked) [data-ov-exit]').length,
      selected: tile.querySelectorAll('.crm-ov-exit-wrap.is-selected').length,
      closes: tile.querySelector('.crm-ov-exit-wrap.is-selected [data-ov-expand]')?.getAttribute('aria-expanded'),
      fanout: tile.querySelectorAll('.crm-ov-edge.is-fanout').length,
      // No label is cut to a fragment: a pill shows the whole pipeline name.
      cut: [...tile.querySelectorAll('.crm-ov-exits:not(.is-linked) .crm-ov-exit-short')].filter((s) => s.offsetWidth && s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent)
    }));
    assert.deepEqual(pills, { exits: exitsBefore, selected: 1, closes: 'true', fanout: pills.fanout, cut: [] }, `the exits once a hand-off is open: ${JSON.stringify(pills)}`);
    assert.ok(pills.fanout >= exitsBefore, 'one fan-out line per exit');
    assert.equal(await page.locator('.crm-ov-board [data-ov-lane]').count(), 1, 'the opened pipeline is not a sales pipeline: no lane of its own');
    await shot(page, 'ov-02b-handoff-open');
    const other = page.locator('.fmd-tile[data-kind="pipeline"] .crm-ov-exit-wrap:not(.is-selected) [data-ov-expand]');
    if (await other.count()) {
      const key = await other.first().getAttribute('data-ov-expand');
      await other.first().click();
      await page.waitForSelector(`.crm-ov-exit-wrap.is-selected [data-ov-expand="${key}"]`);
      assert.equal(await page.locator('[data-ov-seam]').count(), 1, 'another hand-off replaces the open one');
    }
    await page.locator('.crm-ov-exit-wrap.is-selected [data-ov-expand]').click();
    await page.waitForFunction(() => !document.querySelector('[data-ov-seam]'));
    assert.equal(await page.locator('.fmd-tile[data-kind="pipeline"] .crm-ov-stage').count(), before, 'closing it leaves the one pipeline');

    // The three-dot menu switches the pipeline to a flowchart.
    await page.locator('.fmd-tile[data-kind="pipeline"] [data-fmd-menu]').click();
    await page.waitForSelector('.fmd-menu [data-fmd-style="flowchart"]');
    await shot(page, 'ov-03-menu');
    await page.locator('.fmd-menu [data-fmd-style="flowchart"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-node');
    assert.equal(await page.locator('.fmd-tile[data-kind="pipeline"]').getAttribute('data-style'), 'flowchart');
    // Arrows are measured and drawn on the next frame.
    await page.waitForSelector('.crm-ov-flow .crm-ov-edge.is-order', { state: 'attached', timeout: 5000 });
    await shot(page, 'ov-04-flowchart');
    // The flowchart has the same lane as a bottom rail, with a drop line from each stage that lost leads.
    assert.equal(await page.locator('.crm-ov-flow [data-ov-lane=""]').count(), 1, 'the lane in the flowchart');
    assert.equal(await page.locator('.crm-ov-flow .crm-ov-edge.is-drop').count(), 2, 'a drop line per stage with losses');
    // The flowchart opens a hand-off the same way.
    await page.locator('.fmd-tile[data-kind="pipeline"] [data-ov-expand]').first().click();
    await page.waitForSelector('.crm-ov-flow.is-open [data-ov-seam]');
    assert.ok(await page.locator('.crm-ov-flow .crm-ov-fcol.is-linked .crm-ov-node').count() >= 1, 'the opened pipeline as nodes');
    await shot(page, 'ov-04b-flowchart-handoff');
    // Move the list up beside nothing: list before summary.
    await page.locator('.fmd-tile[data-kind="list"] [data-fmd-menu]').click();
    await page.locator('.fmd-menu [data-fmd-move="-1"]').click();
    await page.waitForTimeout(260); // the others ease into their new places
    laid = await tiles(page);
    assert.deepEqual(laid.map((t) => t.kind), ['pipeline', 'schedule', 'list', 'summary']);
    assert.ok(laid[2].left < laid[3].left && laid[2].top === laid[3].top, 'the list now sits on the left of the pair');

    // A narrow panel (the assistant docked on the left): every widget is full width, nothing wider than the page.
    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForTimeout(250);
    laid = await tiles(page);
    assert.ok(laid.every((t) => Math.abs(t.width - laid[0].width) < 2), `every widget full width: ${JSON.stringify(laid)}`);
    assert.ok(laid[3].top > laid[2].top, 'the halves stack');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing wider than the panel');
    // The arrows are redrawn for the narrower pipeline, so they no longer hold it at its wide size.
    await page.waitForTimeout(250);
    const pipeExtra = await page.evaluate(() => [...document.querySelectorAll('.crm-ov-flow, .crm-ov-board')].map((surface) => {
      const left = surface.getBoundingClientRect().left;
      const right = Math.max(...[...surface.children].filter((c) => !c.matches('svg')).map((c) => c.getBoundingClientRect().right - left));
      return Number(surface.querySelector('.crm-ov-arrows')?.getAttribute('width') || 0) - right;
    }));
    assert.ok(pipeExtra.every((d) => d <= 12), `the arrows never hold the pipeline wider than its columns after a resize: ${pipeExtra}`);
    await shot(page, 'ov-05-narrow');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a contacts board grouped by Partner stage: the pipeline of partner stages, and a drag writes the contact field', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1280, height: 900 });
    await pickView(page, 'Referral partners');
    // As an overview its pipeline is the field's options, from /map.
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    const stages = await page.locator('.crm-ov-stage .crm-ov-stage-title').allInnerTexts();
    assert.deepEqual(stages.map((t) => t.trim()), ['New partner', 'Introduced', 'Referring', 'Top partner', 'Dormant']);
    await shot(page, 'ov-06-partners-overview');
    // The board: drag Rita from New partner to Introduced; the contact's field is written with its revision.
    await page.locator('.crm-head [data-layout="board"]').click();
    await page.waitForSelector('.crm-board .crm-card[draggable="true"]', { timeout: 20000 });
    await settle(page);
    const card = page.locator('.crm-board .crm-col[data-col="new_partner"] .crm-card').filter({ hasText: 'Rita Realtor' });
    await card.dragTo(page.locator('.crm-board .crm-col[data-col="introduced"] .crm-col-body'));
    await page.waitForFunction(() => !!document.querySelector('.crm-board .crm-col[data-col="introduced"] .crm-card'), null, { timeout: 10000 });
    await shot(page, 'ov-07-partner-dragged');
    let stored = '';
    for (let i = 0; i < 40 && stored !== 'introduced'; i++) {
      const rows = (await inject('POST', `/v1/crm/organizations/${orgId}/query`, { collection: 'contacts', definition: { filter: { match: 'all', rules: [] }, group_by: '', layout: 'list' }, search: 'Rita', limit: 5 })).rows;
      stored = String(rows.find((r) => r.name === 'Rita Realtor')?.['cf.partner_stage'] || '');
      if (stored !== 'introduced') await page.waitForTimeout(250);
    }
    assert.equal(stored, 'introduced', 'the contact field was written');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The pipeline widget at the widths it meets, with three- and four-digit counts: nothing in a tile overlaps or spills,
// it never scrolls sideways, and it picks its layout from its own width (across with room; across with hand-offs
// wrapping below; down the widget with the exits in one menu). Then a chain of hand-offs, one choice per level.
test('the pipeline widget at each width, and a chain of hand-offs', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  bigCounts = true;
  try {
    const { page, errors } = await openPage(browser, { width: 1180, height: 900 });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    const TILE = '.fmd-tile[data-kind="pipeline"]';
    const report = () => page.locator(TILE).evaluate((tile) => {
      const body = tile.querySelector('.fmd-body'), scroll = tile.querySelector('.crm-ov-scroll'), surface = tile.querySelector('.crm-ov-surface');
      const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const overlaps = [];
      for (const card of tile.querySelectorAll('.crm-ov-stage, .crm-ov-node')) {
        const kids = [...card.querySelectorAll('.crm-ov-stage-title, .crm-ov-stage-count, .crm-ov-stage-foot > span, .crm-ov-node-title, .crm-ov-node b, .crm-ov-node-auto')].filter((k) => k.offsetWidth);
        const box = card.getBoundingClientRect();
        for (let i = 0; i < kids.length; i++) {
          const a = kids[i].getBoundingClientRect();
          if (a.right > box.right + 1 || a.bottom > box.bottom + 1) overlaps.push(`${card.textContent.trim().slice(0, 14)}: ${kids[i].className} spills`);
          for (let j = i + 1; j < kids.length; j++) if (!kids[i].contains(kids[j]) && !kids[j].contains(kids[i]) && hit(a, kids[j].getBoundingClientRect())) overlaps.push(`${card.textContent.trim().slice(0, 14)}: ${kids[i].className} x ${kids[j].className}`);
        }
      }
      const cut = [...tile.querySelectorAll('.crm-ov-stage-title, .crm-ov-node-title')].filter((t) => t.offsetWidth && t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent.trim());
      const segs = [...tile.querySelectorAll('.crm-ov-seg')];
      return {
        width: Math.round(body.getBoundingClientRect().width), sideways: scroll.scrollWidth - scroll.clientWidth, height: Math.round(tile.getBoundingClientRect().height),
        down: surface.classList.contains('is-vertical'), wrapped: segs.filter((s) => s.classList.contains('is-wrapped')).length, levels: segs.length,
        menus: [...tile.querySelectorAll('.crm-ov-xpill')].filter((b) => b.offsetWidth).length, overlaps, cut
      };
    });
    const pick = async (style) => {
      await page.locator(`${TILE} [data-fmd-menu]`).click();
      await page.locator(`.fmd-menu [data-fmd-style="${style}"]`).click();
      await page.waitForTimeout(200);
    };
    const open = async (level, id) => {
      const down = await page.locator(`${TILE} .crm-ov-surface.is-vertical`).count();
      if (down) { await page.locator(`${TILE} [data-ov-xmenu="${level}"]`).click(); await page.locator(`.crm-ov-xmenu [data-ov-xitem="${level}|pipeline:${id}"]`).click(); }
      else await page.locator(`${TILE} [data-ov-expand="${level}|pipeline:${id}"]`).click();
      await page.waitForSelector(`${TILE} .crm-ov-seg[data-ov-level="${level + 1}"]`);
      await page.waitForTimeout(400);
    };
    const results = {};
    for (const style of ['board', 'flowchart']) {
      await page.setViewportSize({ width: 1180, height: 900 });
      await pick(style);
      for (const width of [1150, 950, 750, 600, 450]) {
        await page.setViewportSize({ width, height: 900 });
        await page.mouse.move(2, 2);
        await page.waitForTimeout(250);
        const closed = await report();
        await shotTile(page, `w-${style}-${width}-closed`);
        await open(0, 'test_install');
        await page.mouse.move(2, 2);
        const opened = await report();
        await shotTile(page, `w-${style}-${width}-open`);
        if (process.env.CRM_OV_MEASURE) console.log('MEASURE', style, width, JSON.stringify({ closed, opened }));
        for (const [state, r] of [['closed', closed], ['open', opened]]) {
          assert.deepEqual(r.overlaps, [], `${style} at ${width}, ${state}: nothing in a tile overlaps or spills`);
          assert.deepEqual(r.cut, [], `${style} at ${width}, ${state}: no stage name cut`);
          assert.ok(r.sideways <= 1, `${style} at ${width}, ${state}: no sideways scroll: ${JSON.stringify({ ...r, overlaps: undefined })}`);
          assert.equal(r.menus > 0, r.down, `${style} at ${width}, ${state}: down the widget the exits are one menu`);
        }
        assert.equal(opened.levels, 2, 'the hand-off is open');
        results[`${style}-${width}`] = [closed.down ? 'down' : 'across', opened.down ? 'down' : opened.wrapped ? 'wrapped' : 'beside'];
        await page.locator(`${TILE} ${opened.down ? '[data-ov-xmenu="0"]' : '.crm-ov-exit-wrap.is-selected [data-ov-expand]'}`).click();
        if (opened.down) await page.locator('.crm-ov-xmenu [data-ov-xitem="0|pipeline:test_install"]').click();
        await page.waitForFunction((sel) => !document.querySelector(`${sel} .crm-ov-seg[data-ov-level="1"]`), TILE);
      }
    }
    if (process.env.CRM_OV_MEASURE) console.log('LAYOUTS', JSON.stringify(results));
    // Wide: across with room; narrow: down the widget.
    assert.deepEqual(results['board-1150'][0], 'across');
    assert.deepEqual(results['board-450'], ['down', 'down']);
    assert.deepEqual(results['flowchart-450'], ['down', 'down']);

    // A chain: Sales → Install → Warranty, each level with its own seam; Warranty's way back to Sales is a plain pill.
    await page.setViewportSize({ width: 1440, height: 900 });
    await pick('board');
    await page.mouse.move(2, 2);
    // Back across once the widget is wide again (it went down at 450 and 600).
    await page.waitForFunction((sel) => !document.querySelector(`${sel} .crm-ov-surface`).classList.contains('is-vertical'), TILE, { timeout: 3000 });
    await open(0, 'test_install');
    await open(1, 'test_warranty');
    const chain = await page.locator(TILE).evaluate((tile) => ({
      levels: tile.querySelectorAll('.crm-ov-seg').length, seams: [...tile.querySelectorAll('.crm-ov-seam-label')].map((s) => s.textContent.trim()),
      cycle: !!tile.querySelector('[data-ov-exit^="~2~pipeline:"]') && !tile.querySelector('[data-ov-expand^="2|"]'),
      handoffs: tile.querySelectorAll('.crm-ov-edge.is-handoff').length,
      page: document.documentElement.scrollHeight <= innerHeight, sideways: tile.querySelector('.crm-ov-scroll').scrollWidth - tile.querySelector('.crm-ov-scroll').clientWidth
    }));
    assert.deepEqual({ ...chain, handoffs: chain.handoffs > 1 }, { levels: 3, seams: ['Install pipeline', 'Warranty pipeline'], cycle: true, handoffs: true, page: true, sideways: 0 }, `the chain: ${JSON.stringify(chain)}`);
    await shot(page, 'w-chain-1440');
    // Another choice at level 0 closes everything after it.
    await open(0, 'test_service');
    assert.deepEqual(await page.locator(`${TILE} .crm-ov-seam-label`).allInnerTexts(), ['Service pipeline'], 'one choice per level');
    // Closing level 0's choice closes the chain.
    await page.locator(`${TILE} .crm-ov-exit-wrap.is-selected [data-ov-expand]`).click();
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .crm-ov-seg`).length === 1, TILE);
    assert.deepEqual(errors, []);
  } finally { bigCounts = false; await browser.close(); }
});

// The pipeline boards (docs/architecture/crm-overview.md "Pipeline boards"): every other test here blocks the flow
// router, so they keep covering the compact tiles the widget falls back to.
test('the pipeline boards: stage boards and their automations, stacked outcomes, routed arrows, the legend, the glide', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 2000, height: 1150 }, HARNESS, { boards: true });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    const TILE = '.fmd-tile[data-kind="pipeline"]';
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    // Summary's Won and Lost are the outcome boards' numbers.
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-won`, { timeout: 20000 });
    await settle(page);
    const ends = await page.evaluate((T) => {
      const board = (kind) => kind === 'won' ? String(parseInt(document.querySelector(`${T} .crm-ov-bd.is-won .crm-ov-bd-won`)?.textContent || '', 10)) : document.querySelector(`${T} .crm-ov-bd.is-outcome.is-${kind} .crm-ov-bd-stats b .is-full`)?.textContent.trim();
      const stat = (re) => [...document.querySelectorAll('.fmd-tile[data-kind="summary"] .crm-ov-stat')].find((x) => re.test(x.querySelector('small').textContent))?.querySelector('b').textContent.trim();
      return { won: [board('won'), stat(/^Won/)], lost: [board('lost'), stat(/^Lost/)] };
    }, TILE);
    assert.ok(ends.won[0] && ends.lost[0], `outcome boards with counts: ${JSON.stringify(ends)}`);
    assert.deepEqual([ends.won[1], ends.lost[1]], [ends.won[0], ends.lost[0]], `Summary matches the outcome boards: ${JSON.stringify(ends)}`);
    // The arrows are drawn a frame after the boards.
    await page.waitForSelector(`${TILE} .crm-ov-arrows .crm-ov-bedge`, { state: 'attached', timeout: 5000 });
    // The end of the line: exactly the boards no drawn arrow leaves (a hand-off whose ends are not shown says where it continues).
    const stops = await page.locator(TILE).evaluate((tile) => {
      const from = new Set([...tile.querySelectorAll('.crm-ov-arrows .crm-ov-bedge')].flatMap((p) => String(p.dataset.from || '').split(' ')));
      return [...tile.querySelectorAll('.crm-ov-bseg:not(.is-gone) .crm-ov-bd[data-ov-board]:not(.is-draft)')].map((el) => ({ id: el.dataset.ovBoard, lost: el.classList.contains('is-lost'), end: el.classList.contains('is-end'), cont: el.querySelector('.crm-ov-bd-cont')?.textContent || '', open: el.classList.contains('is-selected'), out: from.has(el.dataset.ovBoard), title: el.title, edge: parseFloat(getComputedStyle(el).borderRightWidth) }));
    });
    assert.ok(stops.some((b) => b.lost && b.end), `Lost is an end: ${JSON.stringify(stops)}`);
    assert.deepEqual(stops.filter((b) => b.end && (b.out || b.title !== 'End of the line' || b.edge < 3)), [], 'an end has no arrow out, the tooltip and the thick right edge');
    assert.deepEqual(stops.filter((b) => !b.end && !b.out && !b.open && !/^Continues in /.test(b.cont)), [], 'every board without an arrow out is an end or says where it continues');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const report = () => page.locator(TILE).evaluate((tile) => {
      const R = (el) => el.getBoundingClientRect();
      const boards = [...tile.querySelectorAll('.crm-ov-bseg:not(.is-gone) [data-ov-board]')].map((el) => ({ id: el.dataset.ovBoard, src: el.classList.contains('crm-ov-src'), r: R(el) }));
      const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const overlaps = [];
      for (let i = 0; i < boards.length; i++) for (let j = i + 1; j < boards.length; j++) if (hit(boards[i].r, boards[j].r)) overlaps.push(`${boards[i].id} x ${boards[j].id}`);
      const scroll = tile.querySelector('.crm-ov-scroll'), heads = [...tile.querySelectorAll('.crm-ov-arrows .crm-ov-bhead')].map((h) => h.dataset.to);
      const outcomes = [...tile.querySelectorAll('.crm-ov-bseg[data-ov-level="0"] > .is-outcomes')].map((c) => [...c.children].map((el) => el.classList.contains('is-won') ? 'signed' : el.className.match(/is-(won|lost|cancelled|pipeline|field)/)?.[1]));
      const last = [...tile.querySelectorAll('.crm-ov-bseg:not(.is-gone)')].pop(), lr = last && R(last), sr = R(scroll);
      const signedToLost = [...tile.querySelectorAll('.crm-ov-arrows .crm-ov-bedge')].filter((p) => /lost$/.test(p.dataset.to) && String(p.dataset.from).split(' ').some((f) => f === tile.querySelector('.crm-ov-bd.is-won')?.dataset.ovBoard)).length;
      const rows = [...tile.querySelectorAll('.crm-ov-bd-row')];
      const spills = [...tile.querySelectorAll('.crm-ov-bseg:not(.is-gone) [data-ov-board]')].filter((el) => R(el).bottom > R(el.closest('.crm-ov-bseg')).bottom + 1).map((el) => el.dataset.ovBoard);
      return {
        spills, inner: scroll.scrollHeight - scroll.clientHeight, page: document.documentElement.scrollHeight - innerHeight, hidden: [...tile.querySelectorAll('.crm-ov-bseg:not(.is-gone)')].filter((s) => R(s).top < R(scroll).top - 1 || R(s).bottom > R(scroll).bottom + 1).length, wrapped: tile.querySelectorAll('.crm-ov-bseg.is-wrapped').length, narrowest: Math.round(Math.min(...boards.filter((b) => !b.src).map((b) => b.r.width))), overlaps, sideways: scroll.scrollWidth - scroll.clientWidth,
        outcomes, heads, rows: rows.length, marked: rows.filter((r) => r.querySelectorAll('.fam-mark').length === 2).length,
        segs: tile.querySelectorAll('.crm-ov-bseg:not(.is-gone)').length, tiles: tile.querySelectorAll('.crm-ov-stage').length,
        seams: [...tile.querySelectorAll('.crm-ov-seam-label')].map((s) => s.textContent.trim()), carry: tile.querySelectorAll('.crm-ov-bedge.is-carry').length,
        pageSideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, left: Math.round(scroll.scrollLeft), inView: !!lr && lr.left >= sr.left - 1 && (lr.right <= sr.right + 1 || lr.left <= sr.left + 80), signedToLost,
        inset: parseFloat(tile.querySelector('.crm-ov-bseg[data-ov-level="0"]')?.style.paddingRight) || 0
      };
    });
    const setOpen = (value) => pickOpen(page, TILE, value);
    // The first part draws hand-offs always to the right; Auto has its own part below.
    const choices = await setOpen('right');
    assert.deepEqual(choices.map((c) => c[0]), ['Auto', 'To the right', 'Below'], 'the three choices, in the ⋯ menu');
    await page.mouse.move(2, 2);
    const closed = await report();
    if (process.env.CRM_OV_MEASURE) console.log('BOARDS', JSON.stringify(closed));
    await shotTile(page, 'boards-2000');
    assert.equal(closed.tiles, 0, 'boards, not tiles, when they fit');
    assert.ok(closed.narrowest >= 150, `no stage or outcome board is narrower than BOARD_MIN: ${closed.narrowest}`);
    assert.deepEqual(closed.overlaps, [], 'no board overlaps another');
    assert.ok(closed.sideways <= 1 && closed.pageSideways <= 0, 'no sideways scroll while it fits');
    assert.equal(closed.marked, closed.rows, 'every automation row has its two marks (when, then)');
    // Signed stands over Lost in one column (no Won board); the hand-offs are the column after it.
    assert.deepEqual(closed.outcomes.length, 2, `two outcome columns: ${JSON.stringify(closed.outcomes)}`);
    assert.deepEqual([closed.outcomes[0][0], closed.outcomes[0].includes('lost'), closed.outcomes[0].includes('won')], ['signed', true, false], `Signed over Lost: ${JSON.stringify(closed.outcomes)}`);
    assert.ok(closed.outcomes[1].length >= 2 && closed.outcomes[1].every((k) => k === 'pipeline'), `hand-offs after Signed: ${JSON.stringify(closed.outcomes)}`);
    assert.equal(closed.signedToLost, 0, 'no arrow from Signed to Lost');
    assert.equal(closed.inset, 0, 'no line along the edge: no inset');
    // One head per destination for the buses: Lost and Won are reached from every stage, by one trunk each.
    const lostHeads = closed.heads.filter((to) => /^oc:[^~].*lost$/.test(to)).length;
    assert.equal(lostHeads, 1, `one arrowhead into Lost: ${closed.heads}`);

    // A click on an arrow drops down what makes it (here the Lost rule) and lights it on its board; Escape closes it.
    const point = await page.locator(TILE).evaluate((tile) => {
      const path = [...tile.querySelectorAll('.crm-ov-arrows .crm-ov-bhit')].find((p) => /lost$/.test(p.dataset.to));
      if (!path) return null;
      const at = path.getPointAtLength(path.getTotalLength() * 0.3), m = path.getScreenCTM();
      return { x: at.x * m.a + at.y * m.c + m.e, y: at.x * m.b + at.y * m.d + m.f };
    });
    assert.ok(point, 'the arrow into Lost can be clicked');
    await page.mouse.click(point.x, point.y);
    await page.waitForSelector('.crm-ov-arrowpop', { timeout: 3000 });
    await page.waitForTimeout(350);
    const reasons = await page.evaluate((T) => ({
      items: [...document.querySelectorAll('.crm-ov-arrowpop [data-ov-arrow-ref]')].map((b) => [b.dataset.ovArrowRef, b.querySelector('b').textContent]),
      lit: [...document.querySelectorAll(`${T} .is-lit`)].map((el) => el.dataset.ovRefs),
      faded: document.querySelector(`${T} .crm-ov-arrows`).classList.contains('has-arrow'),
      head: document.querySelector('.crm-ov-arrowpop h4').textContent.trim()
    }), TILE);
    await shot(page, 'arrow-reasons');
    assert.deepEqual(reasons.items, [['test:rule-lost', 'Lost before Signed']], `the arrow's reasons: ${JSON.stringify(reasons)}`);
    assert.ok(reasons.lit.length >= 1 && reasons.lit.every((r) => r.split(' ').includes('test:rule-lost')) && reasons.faded && /Lost$/.test(reasons.head), `lit on its board: ${JSON.stringify(reasons)}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.crm-ov-arrowpop', { state: 'detached', timeout: 3000 });
    assert.equal(await page.locator(`${TILE} .is-lit`).count(), 0, 'closing unlights it');
    // GP-712: the arrow toggles its drop-down: a second click closes it (it did not open again), a third opens it.
    await page.mouse.click(point.x, point.y);
    await page.waitForSelector('.crm-ov-arrowpop', { timeout: 3000 });
    await page.waitForTimeout(350); // its drop-in animation passes over the point
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.crm-ov-arrowpop').count(), 0, 'a second click on the arrow closes its drop-down');
    assert.equal(await page.locator(`${TILE} .is-lit`).count(), 0, 'and unlights it');
    await page.mouse.click(point.x, point.y);
    await page.waitForSelector('.crm-ov-arrowpop', { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.crm-ov-arrowpop', { state: 'detached', timeout: 3000 });
    await page.mouse.move(2, 2);

    // Idle: nothing changes and nothing runs.
    const idle = () => page.locator(TILE).evaluate((tile) => new Promise((done) => {
      let n = 0; const mo = new MutationObserver((list) => { n += list.length; });
      mo.observe(tile, { subtree: true, childList: true, attributes: true, characterData: true });
      setTimeout(() => { mo.disconnect(); done({ mutations: n, running: document.getAnimations().filter((a) => a.playState === 'running').length }); }, 1200);
    }));
    assert.deepEqual(await idle(), { mutations: 0, running: 0 }, 'idle: no mutations, no animations');

    // Hovering a board brings its arrows forward and routes nothing again.
    // The base lines (the highlight is a layer of its own over them).
    const base = (svg) => { const c = svg.cloneNode(true); c.querySelector('.crm-ov-hot')?.remove(); return c.innerHTML; };
    const before = await page.locator(`${TILE} .crm-ov-arrows`).evaluate(base);
    await page.locator(`${TILE} .crm-ov-bd[data-ov-stage] .crm-ov-bd-head`).first().hover();
    await page.waitForTimeout(250);
    assert.ok(await page.locator(`${TILE} .crm-ov-arrows.has-hot`).count() === 1, 'its arrows are brought forward');
    assert.equal(await page.locator(`${TILE} .crm-ov-arrows`).evaluate(base), before, 'hovering routes nothing again');
    await page.mouse.move(2, 2);
    await page.keyboard.press('Escape');

    // The legend in the widget's ⋯ menu.
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.locator('.fmd-menu [data-fmd-own="0"]').click();
    await page.waitForSelector('.crm-ov-legend .fam-legend');
    assert.ok(await page.locator('.crm-ov-legend .fam-mark.is-trigger').count() >= 8 && await page.locator('.crm-ov-legend .fam-mark.is-topic').count() >= 8, 'the legend shows both kinds of mark');
    await shot(page, 'boards-legend');
    await page.keyboard.press('Escape');
    // Automation rows: one line, its marks and then only its own name; each mark's tooltip says this automation's when
    // and what; the whole of it in one sentence on the row (Jack, 2026-12-15).
    const rowsNow = await page.locator(`${TILE} .crm-ov-bd-row`).evaluateAll((rows) => rows.map((r) => ({ small: !!r.querySelector('small'), name: r.querySelector('.crm-ov-bd-row-text b')?.textContent.trim() || '', full: r.dataset.fmFulltext || '', when: r.querySelector('.fam-mark.is-trigger')?.title || '', what: r.querySelector('.fam-mark.is-topic')?.title || '' })));
    assert.ok(rowsNow.length > 0, 'rows to check');
    assert.deepEqual(rowsNow.filter((r) => r.small || !r.name || !r.full || !/^Triggers /.test(r.when) || !r.what || /^(Create the to-do|When )/.test(r.name)), [], 'one line: marks, then its own name; tooltips and the sentence');
    const marks = await page.evaluate(() => {
      const M = window.FirstMateAutomationMarks;
      const timer = { phase: 'during', trigger: { kind: 'hook', event: 'work.node.timer', label: 'When Claim decision reaches its timer' }, when: 'When Claim decision reaches its timer', then: ['Create the to-do “Call the adjuster about the claim decision”'], topic: 'tasks' };
      const form = { phase: 'during', trigger: { kind: 'outcome', event: 'flow.run.completed', label: 'When the flow “Inspection” ends with “Done”' }, then: ['Text the customer “Thanks!”'], topic: 'messages' };
      const done = { phase: 'during', trigger: { kind: 'hook', event: 'work.node.completed', label: 'When Claim decision is completed' }, then: ['Notify the team “Order materials”'], topic: 'notifications' };
      return { timer: [M.trigger(timer), M.topic(timer), M.name(timer), M.whatTip(timer), M.sentence(timer)], form: [M.trigger(form), M.name(form)], done: [M.trigger(done), M.whenTip(done), M.name(done)] };
    });
    assert.deepEqual(marks, {
      timer: ['timer', 'todo', 'Call the adjuster about the claim decision', 'Adds a to-do: Call the adjuster about the claim decision', 'When Claim decision reaches its timer: adds a to-do “Call the adjuster about the claim decision”'],
      form: ['form', 'Text the customer'], done: ['done', 'Triggers when Claim decision is completed', 'Order materials']
    }, 'a work item\'s timer is a timer; a to-do is added, not done; a finished flow is a form');
    await page.mouse.click(4, 4);

    // Opening a hand-off: the boards glide, the new level slides out from behind its seam, then everything stops.
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(60);
    assert.ok(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length) > 0, 'it moves');
    // Frames of the glide: every animation held at the same moment while the picture is taken.
    if (SHOTS) for (const t of [40, 110, 190]) {
      await page.evaluate((ms) => document.getAnimations().forEach((x) => { x.pause(); x.currentTime = ms; }), t);
      await shotTile(page, `boards-open-frame-${t}`);
    }
    if (SHOTS) await page.evaluate(() => document.getAnimations().forEach((x) => x.play()));
    await page.waitForTimeout(500);
    const opened = await report();
    if (process.env.CRM_OV_MEASURE) console.log('OPENED', JSON.stringify(opened));
    await shotTile(page, 'boards-2000-open');
    assert.deepEqual([opened.segs, opened.seams], [2, ['Install pipeline']], 'Install opened after Sales');
    assert.ok(opened.carry >= 1, 'the hand-off carries on into Install');
    assert.deepEqual(opened.overlaps, [], 'opened: no board overlaps another');
    assert.ok(opened.narrowest >= 150 && opened.pageSideways <= 0 && opened.inView && opened.wrapped === 0, `opened to the right, in view, the page never sideways: ${JSON.stringify(opened)}`);
    assert.deepEqual(await idle(), { mutations: 0, running: 0 }, 'after the glide: no mutations, no animations');
    // Swapping slides one out and the other in, and leaves nothing behind.
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_service"]`).click();
    await page.waitForTimeout(600);
    const swapped = await report();
    assert.deepEqual([swapped.segs, swapped.seams, await page.locator(`${TILE} .is-gone`).count()], [2, ['Service pipeline'], 0], 'swapped');
    // Closing slides it back.
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_service"]`).click();
    await page.waitForTimeout(600);
    assert.equal((await report()).segs, 1, 'closed');

    // With reduced motion nothing moves.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(30);
    assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length), 0, 'reduced motion: nothing moves');
    assert.equal((await report()).segs, 2);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Narrower than the chain: it scrolls sideways inside the widget (never the page), boards stay at least 150 px, the
    // levels keep one row, and opening scrolls the opened pipeline into view (1600 is the room a 1920 screen leaves
    // beside the sidebar).
    for (const [w, h] of [[1600, 1080], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(600);
      await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
      await page.waitForTimeout(700);
      await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
      await page.waitForTimeout(700);
      await page.mouse.move(2, 2);
      await page.waitForTimeout(200);
      const at = await report();
      await shotTile(page, `boards-${w}-open`);
      assert.equal(await page.locator(`${TILE} .crm-ov-boards-scroll.has-more-r`).count(), 0, 'scrolled to the end: no fade on the right');
      assert.deepEqual([at.segs, at.wrapped, at.sideways > 1, at.pageSideways <= 0, at.page <= 0, at.inView, at.left > 0, at.narrowest >= 150, at.spills, at.overlaps, at.inner <= 1], [2, 0, true, true, true, true, true, true, [], [], true], `${w}x${h}, open: ${JSON.stringify(at)}`);
      assert.deepEqual(await idle(), { mutations: 0, running: 0 }, `${w}: settled`);
      // Scrolling sideways moves the arrows with the boards and routes nothing again.
      await page.mouse.move(2, 2);
      const arrows = await page.locator(`${TILE} .crm-ov-arrows`).evaluate((svg) => svg.innerHTML.replace(/ is-hot/g, ''));
      await page.locator(`${TILE} .crm-ov-boards-scroll`).evaluate((s) => { s.scrollLeft = 0; });
      await page.waitForTimeout(200);
      const after = await page.locator(`${TILE} .crm-ov-arrows`).evaluate((svg) => svg.innerHTML.replace(/ is-hot/g, ''));
      { let i = 0; while (i < after.length && after[i] === arrows[i]) i++; assert.equal(after, arrows, `scrolling routes nothing again (at ${i}: ${arrows.slice(i - 40, i + 60)} | ${after.slice(i - 40, i + 60)})`); }
      assert.equal(await page.locator(`${TILE} .crm-ov-boards-scroll.has-more-r`).count(), 1, 'a fade where there is more');
      // GP-729: a sideways wheel (a trackpad, Shift+wheel) over a board's list scrolls the boards: the list holds only its
      // own up and down, never sideways.
      const sc = page.locator(`${TILE} .crm-ov-boards-scroll`);
      const end = await sc.evaluate((s) => { s.scrollLeft = s.scrollWidth; return s.scrollLeft; });
      await page.waitForTimeout(200);
      const over = await sc.evaluate((s) => {
        const r = s.getBoundingClientRect();
        const l = [...s.querySelectorAll('.crm-ov-bd-list')].map((el) => el.getBoundingClientRect()).find((b) => b.height > 20 && b.left > r.left + 40 && b.right < r.right - 10);
        return l && { x: l.left + l.width / 2, y: l.top + Math.min(l.height / 2, 30) };
      });
      assert.ok(over, `${w}: a board list in view`);
      await page.mouse.move(over.x, over.y);
      assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.crm-ov-bd-list'), over), `${w}: the pointer is on a board's list`);
      await page.mouse.wheel(-200, 0);
      await page.waitForTimeout(400);
      assert.ok(await sc.evaluate((s) => s.scrollLeft) < end - 50, `${w}: a sideways wheel over a board's list scrolls the boards`);
      await page.mouse.move(2, 2);
    }
    // Closing scrolls back.
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(700);
    assert.equal((await report()).segs, 1, 'closed again');

    // The "below" setting: the hand-off opens under its pipeline, the levels share the height (no scrolling up and down),
    // and the line to it runs in an edge lane that moves the level inward only while it is there.
    await page.setViewportSize({ width: 1600, height: 1080 });
    await page.waitForTimeout(400);
    await setOpen('below');
    assert.equal(await page.locator(`${TILE} .crm-ov-boards.is-below`).count(), 1, 'below');
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(700);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(200);
    const under = await report();
    await shotTile(page, 'boards-1600-below');
    assert.deepEqual([under.segs, under.wrapped, under.inner <= 1, under.hidden, under.page <= 0, under.spills, under.overlaps, under.carry >= 1, under.inset], [2, 1, true, 0, true, [], [], true, 14], `below: ${JSON.stringify(under)}`);
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(700);
    assert.equal((await report()).inset, 0, 'closed: no edge line, no inset');

    // Auto (the default): the opened pipeline stacks below in a tall widget and opens to the right, scrolling sideways,
    // in a short one; it decides from the widget's own size, switches once each way across the line and never flips.
    await page.setViewportSize({ width: 1600, height: 700 });
    await page.waitForTimeout(500);
    await setOpen('auto');
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(900);
    await page.mouse.move(2, 2);
    const short = await report();
    await shotTile(page, 'boards-auto-short');
    assert.deepEqual([short.segs, short.wrapped, short.sideways > 1, short.inView, short.pageSideways <= 0], [2, 0, true, true, true], `auto, short: to the right ${JSON.stringify(short)}`);
    const nowLabel = (await setOpen('auto'))[0];
    assert.deepEqual(nowLabel, ['Auto', 'now: to the right'], 'the menu says what Auto is doing');
    const modeAt = async (h) => {
      await page.setViewportSize({ width: 1600, height: h });
      await page.waitForTimeout(900);
      const r = await report();
      assert.deepEqual(await idle(), { mutations: 0, running: 0 }, `settled at ${h}`);
      return r;
    };
    const heights = [700, 780, 860, 940, 1020, 1100, 1180, 1260, 1340, 1420, 1500];
    const up = [];
    for (const h of heights) up.push((await modeAt(h)).wrapped);
    const tall = await report();
    await page.mouse.move(2, 2);
    await shotTile(page, 'boards-auto-tall');
    assert.deepEqual([tall.segs, tall.wrapped, tall.inner <= 1, tall.page <= 0, tall.hidden, tall.overlaps], [2, 1, true, true, 0, []], `auto, tall: below ${JSON.stringify(tall)}`);
    assert.deepEqual((await setOpen('auto'))[0], ['Auto', 'now: below']);
    const down = [];
    for (const h of [...heights].reverse()) down.push((await modeAt(h)).wrapped);
    const switches = (list) => list.filter((x, i) => i && x !== list[i - 1]).length;
    assert.deepEqual([switches(up), switches(down), up[0], down.at(-1)], [1, 1, 0, 0], `one switch each way: up ${up} down ${[...down].reverse()}`);
    // Near the line it holds: a few pixels either way change nothing.
    const at = heights[up.indexOf(1)];
    await modeAt(at);
    for (const h of [at - 6, at, at - 6, at]) assert.equal((await modeAt(h)).wrapped, 1, `holds below at ${h}`);
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(700);

    // Narrow (a phone): the boards run down the page (the phone layout; its own test below).
    await page.setViewportSize({ width: 460, height: 900 });
    await page.waitForSelector(`${TILE} .crm-ov-phone`, { timeout: 5000 });
    await page.waitForTimeout(600);
    assert.equal(await page.locator(`${TILE}`).evaluate((t) => t.scrollWidth - t.clientWidth), 0, 'narrow: nothing sideways');
    await shotTile(page, 'boards-900-phone');
    // Wide again: boards.
    await page.setViewportSize({ width: 2000, height: 1150 });
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 5000 });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// Edit mode (docs/architecture/crm-overview.md "Editing a pipeline"): shown only where /map says the pipeline is
// editable, off until turned on from the ⋯ menu, then off again; the gap + inserts a stage (asking about the leads already in
// the pipeline), and the boards glide to the map read again; parallel stages share a column.
test('the pipeline boards: edit mode', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  const open = async () => {
    const opened = await openPage(browser, { width: 2000, height: 1150 }, HARNESS, { boards: true });
    const page = opened.page;
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    await page.waitForTimeout(600);
    return opened;
  };
  const menuLabels = async (page) => {
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.waitForSelector('.fmd-menu');
    const labels = await page.locator('.fmd-menu [role^="menuitem"]').allInnerTexts();
    await page.mouse.click(4, 4);
    await page.waitForSelector('.fmd-menu', { state: 'detached', timeout: 3000 });
    return labels.map((x) => x.trim());
  };
  try {
    Object.assign(EDIT, { editable: false, parallel: false, added: [], calls: [] });
    {
      const { page, errors } = await open();
      assert.deepEqual([await page.locator(`${TILE} [data-ov-edit]`).count(), await page.locator(`${TILE} .crm-ov-gap, ${TILE} [data-ov-rename]`).count()], [0, 0], 'not editable: no edit mode');
      assert.equal(await page.locator(`${TILE} [data-ov-add-auto]`).count(), 0, 'not editable: no + for automations');
      assert.ok(!(await menuLabels(page)).some((x) => /edit pipeline|done editing/i.test(x)), 'not editable: no menu item');
      assert.deepEqual(errors, []);
      await page.close();
    }
    Object.assign(EDIT, { editable: true, parallel: true });
    const { page, errors } = await open();
    // Off until the person turns it on (Edit pipeline in the ⋯ menu): no +, and no Stage group in a stage's menu.
    assert.equal(await page.locator(`${TILE} [data-ov-edit="off"]`).count(), 1, 'editable: off at first');
    assert.equal(await page.locator(`${TILE} .crm-ov-gap, ${TILE} [data-ov-parallel]`).count(), 0, 'no edit tools at first');
    // The + line under a stage's automations is there without edit mode (GP-736): last in the list, on every stage board
    // and in a board's popover, opening the editor for a new automation on that stage.
    const adds = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-stage]`).evaluateAll((bds) => bds.map((bd) => bd.querySelector('.crm-ov-bd-list')?.lastElementChild?.dataset.ovAddAuto?.split('|')[1] === bd.dataset.ovStage));
    assert.ok(adds.length >= 3 && adds.every(Boolean), `a + line under each stage's automations: ${JSON.stringify(adds)}`);
    await page.evaluate(() => { const AE = window.FirstMateAutomationEditor ||= {}; window.__realOpen = AE.open; window.__added = []; AE.open = (o) => { window.__added.push(o.target); }; });
    const plus = page.locator(`${TILE} [data-ov-add-auto]`).first(), wanted = (await plus.getAttribute('data-ov-add-auto')).split('|');
    await plus.click();
    assert.equal(await page.locator('.fmd-layer .crm-ov-pop').count(), 0, 'the + is not a click on the board');
    await page.locator(`${TILE} .crm-ov-bd[data-ov-stage] .crm-ov-bd-stats`).first().click();
    await page.locator('.fmd-layer .crm-ov-pop [data-ov-add-auto]').click();
    assert.deepEqual(await page.evaluate(() => window.__added), Array(2).fill({ scope_template_id: wanted[0], stage_id: wanted[1] }), 'a new automation on that stage, from the board and its popover');
    assert.equal(await page.locator('.fmd-layer .crm-ov-pop').count(), 0, 'the popover closes for the editor');
    await page.evaluate(() => { window.FirstMateAutomationEditor.open = window.__realOpen; });
    await page.locator(`${TILE} .crm-ov-bd[data-ov-stage] .fm-stage-menu [data-fla-button]`).first().click();
    await page.waitForSelector('.fla-pop [data-fla-run], .fla-pop [data-fla-section]', { timeout: 5000 });
    assert.equal(await page.locator('.fla-pop [data-fla-section="stage"]').count(), 0, 'no Stage group before edit mode');
    await page.keyboard.press('Escape');
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.locator('.fmd-menu [role^="menuitem"]', { hasText: 'Edit pipeline' }).click();
    await page.waitForSelector(`${TILE} [data-ov-edit="on"]`, { timeout: 3000 });
    // Parallel stages share a column, each with its own arrow in.
    const shared = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bcol`).evaluateAll((cols) => cols.map((c) => c.querySelectorAll(':scope > .crm-ov-bd[data-ov-stage]').length));
    assert.ok(shared.includes(2), `two parallel stages in one column: ${JSON.stringify(shared)}`);
    assert.ok(await page.locator(`${TILE} .crm-ov-gap`).count() >= 2 && await page.locator(`${TILE} [data-ov-parallel]`).count() >= 2, 'gaps and parallel +');
    // Every stage board has the one stage board header (FirstMateStageBoard) with the stage menu top right; no trash.
    const heads = await page.locator(`${TILE} .crm-ov-bd[data-ov-stage]`).evaluateAll((bds) => bds.map((bd) => ({ head: !!bd.querySelector(':scope > .fm-stage-head [data-stage-title]'), menu: !!bd.querySelector('.fm-stage-menu [data-fla-button]'), trash: !!bd.querySelector('[data-ov-remove], .crm-ov-bd-del') })));
    assert.ok(heads.length >= 3 && heads.every((h) => h.head && h.menu && !h.trash), `stage headers and menus: ${JSON.stringify(heads)}`);
    // The count reads once (the abbreviated copy is hidden), as the map counts it.
    const counts = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-stage] .fm-stage-count`).allInnerTexts();
    assert.ok(counts.length && counts.every((c) => /^\d[\d,]*$/.test(c.trim())), `counts read once: ${JSON.stringify(counts)}`);
    assert.ok(await page.locator(`${TILE} [data-ov-add-auto]`).count() >= 1, 'a + for automations');
    await shotTile(page, 'boards-edit');
    assert.ok((await menuLabels(page)).includes('Done editing'), 'the menu turns it off');
    // The gap + puts a placeholder board there at once: dashed, its name field focused; no dialog.
    const boardsBefore = await page.locator(`${TILE} .crm-ov-bd[data-ov-stage]`).count();
    const gap = page.locator(`${TILE} .crm-ov-gap`).nth(1);
    await gap.hover();
    await page.waitForTimeout(250);
    await gap.click();
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-draft [data-ov-draft-name]:focus`, { timeout: 3000 });
    assert.equal(await page.locator('.crm-ov-ask, .fmd-layer .fmd-pop').count(), 0, 'no dialog for a new stage');
    assert.equal(await page.locator(`${TILE} .crm-ov-bd[data-ov-stage]`).count(), boardsBefore + 1, 'the placeholder is a board');
    assert.equal(await page.locator(`${TILE} .crm-ov-bd.is-draft`).evaluate((b) => getComputedStyle(b).borderLeftStyle), 'dashed');
    // Escape takes it away again.
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-draft`, { state: 'detached', timeout: 3000 });
    await gap.click();
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-draft [data-ov-draft-name]:focus`, { timeout: 3000 });
    await page.keyboard.type('Survey');
    await shotTile(page, 'boards-edit-placeholder');
    await page.keyboard.press('Enter');
    // "Also apply to the 3 leads?" on the board itself, No first.
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-draft [data-ov-apply="no"]`, { timeout: 5000 });
    assert.match(await page.locator(`${TILE} .crm-ov-bd.is-draft .crm-ov-bd-state`).innerText(), /\d+ leads already in this pipeline/);
    await shotTile(page, 'boards-edit-apply');
    // The first save fails (someone else saved first): the board keeps it, in plain words, with Try again.
    EDIT.fail = 'pipeline_changed';
    await page.locator(`${TILE} [data-ov-apply="no"]`).click();
    await page.waitForSelector(`${TILE} .crm-ov-bd.is-draft .crm-ov-bd-state.is-error`, { timeout: 5000 });
    const err = await page.locator(`${TILE} .crm-ov-bd.is-draft .crm-ov-bd-state.is-error`).innerText();
    assert.ok(/Someone else changed this pipeline/.test(err) && !/POST|409|Conflict/.test(err), `plain words: ${err}`);
    await shotTile(page, 'boards-edit-error');
    await page.locator(`${TILE} [data-ov-retry]`).click();
    await page.waitForSelector(`${TILE} [data-ov-apply="no"]`, { timeout: 5000 });
    await page.locator(`${TILE} [data-ov-apply="no"]`).click();
    await page.waitForFunction((T) => [...document.querySelectorAll(`${T} .crm-ov-bd[data-ov-stage] [data-stage-title]`)].some((i) => i.textContent === 'Survey') && !document.querySelector(`${T} .crm-ov-bd.is-draft`), TILE, { timeout: 8000 });
    await shotTile(page, 'boards-edit-inserted');
    const writes = EDIT.calls;
    assert.deepEqual(writes.map((c) => [c.op, c.title, c.apply_to_instances, !!c.template, !!c.stage_id, Number.isInteger(c.expected_revision)]), [['insert_after', 'Survey', 'none', true, true, true], ['insert_after', 'Survey', 'none', true, true, true]], `the writes: ${JSON.stringify(EDIT.calls)}`);
    // The stage menu: Bulk actions and Lists, then Stage (Rename stage, Remove stage) in edit mode.
    const stageMenu = async (i = 0) => {
      await page.locator(`${TILE} .crm-ov-bd[data-ov-stage]:not(.is-draft) .fm-stage-menu [data-fla-button]`).nth(i).click();
      await page.waitForSelector('.fla-pop [data-fla-section="stage"]', { timeout: 5000 });
    };
    await stageMenu();
    assert.deepEqual(await page.locator('.fla-pop [data-fla-section="stage"] .fla-item-label').allInnerTexts(), ['Rename stage', 'Remove stage']);
    await shotTile(page, 'boards-stage-menu');
    // Rename stage: the name becomes a field in place; the same question on the board; Yes applies to the running leads.
    await page.locator('.fla-pop [data-fla-section-item="stage|rename"]').click();
    const name = page.locator(`${TILE} [data-ov-rename]`);
    await name.waitFor({ timeout: 3000 });
    assert.equal(await name.evaluate((i) => document.activeElement === i), true, 'the name field is focused');
    await name.fill('First touch');
    await name.press('Enter');
    await page.waitForSelector(`${TILE} [data-ov-apply="yes"]`, { timeout: 5000 });
    await page.locator(`${TILE} [data-ov-apply="yes"]`).click();
    await page.waitForFunction(() => !document.querySelector('.crm-ov-bd-state'), null, { timeout: 8000 });
    assert.deepEqual(EDIT.calls.at(-1) && [EDIT.calls.at(-1).op, EDIT.calls.at(-1).title, EDIT.calls.at(-1).apply_to_instances], ['rename', 'First touch', 'open'], 'the rename');
    // Undo (Ctrl+Z): the version before the rename comes back, with its leads answer reused; the toast offers Redo.
    await page.waitForTimeout(300);
    const at = EDIT.revision;
    await page.locator('body').press('Control+z');
    await page.waitForSelector('.crm-ov-toast', { timeout: 5000 });
    assert.match(await page.locator('.crm-ov-toast').innerText(), /Undone: Renamed \S.* to First touch/);
    assert.deepEqual(EDIT.restores.at(-1), { version: at - 1, expected_revision: at, apply_to_instances: 'open' }, 'undo restores the version before');
    await shot(page, 'boards-undo-toast');
    await page.locator('.crm-ov-toast button', { hasText: 'Redo' }).click();
    await page.waitForFunction((n) => document.querySelector('.crm-ov-toast')?.innerText.includes('Redone'), null, { timeout: 5000 });
    assert.deepEqual(EDIT.restores.at(-1), { version: at, expected_revision: at + 1, apply_to_instances: 'open' }, 'redo restores the version after');
    // Ctrl+Shift+Z with nothing left to redo does nothing; Ctrl+Z in a field is the field's.
    const sent = EDIT.restores.length;
    await page.locator('body').press('Control+Shift+z');
    await page.locator('.crm-search input, input[type="search"]').first().press('Control+z');
    await page.waitForTimeout(400);
    assert.equal(EDIT.restores.length, sent, 'nothing to redo, and not from a field');
    // Someone else changed it since: a plain refusal.
    EDIT.restoreFail = 'pipeline_changed';
    await page.evaluate(() => document.activeElement?.blur());
    await page.locator('body').press('Control+z');
    await page.waitForFunction(() => /changed since/.test(document.querySelector('.crm-ov-toast')?.innerText || ''), null, { timeout: 5000 });
    // Escape leaves a name as it was.
    await stageMenu(1);
    await page.locator('.fla-pop [data-fla-section-item="stage|rename"]').click();
    await page.locator(`${TILE} [data-ov-rename]`).fill('Nope');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${TILE} [data-ov-rename]`, { state: 'detached', timeout: 3000 });
    // Remove stage opens the remove confirmation beside the menu.
    await stageMenu(1);
    await page.locator('.fla-pop [data-fla-section-item="stage|remove"]').click();
    await page.waitForSelector('.crm-ov-ask [data-ov-rm="leads"]', { timeout: 5000 });
    // It asks only what the stage needs: its leads and its automations; the arrows reconnect unless picked; a view is a warning.
    const ask = page.locator('.crm-ov-ask');
    assert.deepEqual(await ask.locator('[data-ov-rm]').evaluateAll((els) => els.map((e) => e.dataset.ovRm)), ['leads', 'automations', 'arrows']);
    assert.match(await ask.locator('.crm-ov-rm-warn').innerText(), /My leads/);
    assert.equal(await ask.locator('[data-ov-ask-yes]').isDisabled(), true, 'Remove waits for the choices');
    await ask.locator('input[name="ov-rm-leads"][value="lost"]').check();
    assert.equal(await ask.locator('[data-ov-ask-yes]').isDisabled(), true, 'lost needs a reason');
    await ask.locator('[data-ov-rm-reason]').fill('Duplicate');
    await ask.locator('input[name="ov-rm-leads"][value="move"]').check();
    await ask.locator('input[name="ov-rm-automations"][value="delete"]').check();
    assert.equal(await ask.locator('[data-ov-ask-yes]').isDisabled(), false, 'every choice made');
    await shot(page, 'boards-remove-impact');
    await ask.locator('[data-ov-rm-fix]').check();
    const before = EDIT.calls.length;
    await ask.locator('[data-ov-ask-yes]').click();
    await page.waitForSelector('.crm-ov-ask', { state: 'detached', timeout: 5000 });
    const removal = EDIT.calls[before];
    assert.equal(removal.op, 'remove');
    assert.equal(removal.choices.leads.action, 'move');
    assert.ok(removal.choices.leads.to_stage_id, 'to a stage');
    assert.deepEqual([removal.choices.automations, removal.choices.arrows, removal.choices.references.fix], [{ action: 'delete' }, { action: 'reconnect' }, true]);
    // A stage that holds nothing: the plain confirmation.
    EDIT.impact = { revision: EDIT.revision, stage: {}, last_stage: false, leads: { count: 0, options: [] }, automations: { count: 0, items: [] }, arrows: { out: [], reconnect: [] }, inbound: { count: 0, items: [] }, references: { count: 0, items: [] }, parallel_siblings: [], needs_choices: [] };
    await page.waitForTimeout(800);
    await stageMenu(1);
    await page.locator('.fla-pop [data-fla-section-item="stage|remove"]').click();
    await page.waitForFunction(() => /Nothing is in this stage/.test(document.querySelector('.crm-ov-ask')?.innerText || ''), null, { timeout: 5000 });
    assert.equal(await ask.locator('[data-ov-ask-yes]').isDisabled(), false);
    await page.locator('.crm-ov-ask [data-ov-ask-no]').click();
    EDIT.impact = null;
    // History…: the versions, who, when and what changed; Restore this version on an older one.
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.locator('.fmd-menu [role^="menuitem"]', { hasText: 'History' }).click();
    await page.waitForSelector('.crm-ov-ask [data-ov-hist-version]', { timeout: 5000 });
    const rows = page.locator('.crm-ov-ask [data-ov-hist-version]');
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), /Jack Holt[\s\S]*Now[\s\S]*First touch/);
    assert.equal(await rows.first().locator('[data-ov-hist-restore]').count(), 0, 'the current version has no restore');
    await shot(page, 'boards-history');
    const current = EDIT.revision, restoresBefore = EDIT.restores.length;
    await rows.nth(1).locator('[data-ov-hist-restore]').click();
    await page.waitForSelector('.crm-ov-ask', { state: 'detached', timeout: 5000 });
    assert.deepEqual(EDIT.restores.slice(restoresBefore), [{ version: current - 1, expected_revision: current }], 'restores that version');
    await page.waitForFunction(() => /Restored version/.test(document.querySelector('.crm-ov-toast')?.innerText || ''), null, { timeout: 5000 });
    // Placing boards by hand: hold a stage's header and drop it under the next stage, in that stage's column.
    await page.waitForTimeout(600);
    const colOf = (key) => page.evaluate(([T, key]) => { const b = document.querySelector(`${T} .crm-ov-bseg[data-ov-level="0"] [data-ov-board="${key}"]`); const cols = [...document.querySelectorAll(`${T} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bcol`)]; return b ? cols.indexOf(b.parentElement) : -1; }, [TILE, key]);
    const keys = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-stage]`).evaluateAll((els) => els.map((e) => e.dataset.ovBoard));
    const [moved, target] = [keys[0], keys[1]];
    const from = await colOf(moved), into = await colOf(target);
    assert.notEqual(from, into);
    const h = await page.locator(`${TILE} [data-ov-board="${moved}"] .fm-stage-head`).boundingBox(), t = await page.locator(`${TILE} [data-ov-board="${target}"]`).boundingBox();
    await page.mouse.move(h.x + 40, h.y + 8);
    await page.mouse.down();
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.crm-ov-ghost').count(), 1, 'the board lifts after a hold');
    for (let i = 1; i <= 8; i++) { await page.mouse.move(h.x + 40 + (t.x + t.width / 2 - h.x - 40) * i / 8, h.y + 8 + (t.y + t.height - 10 - h.y - 8) * i / 8); await page.waitForTimeout(40); }
    await page.waitForTimeout(500);
    assert.equal(await page.locator(`${TILE} .is-drag-src`).count(), 1, 'the drop place is marked');
    await shot(page, 'boards-drag');
    await page.mouse.up();
    await page.waitForTimeout(700);
    assert.equal(await page.locator('.crm-ov-ghost').count(), 0);
    const stagesWith = (key) => page.evaluate(([T, key]) => document.querySelector(`${T} .crm-ov-bseg[data-ov-level="0"] [data-ov-board="${key}"]`)?.parentElement.querySelectorAll(':scope > .crm-ov-bd[data-ov-stage]').length || 0, [TILE, key]);
    assert.ok(await stagesWith(moved) >= 2, 'it sits in another stage\'s column');
    const placedAt = await colOf(moved);
    assert.equal(await page.locator(`${TILE} .crm-ov-pop`).count(), 0, 'a drag opens no popover');
    // Kept as the widget's layout: a redraw (Board, then Overview again) keeps it.
    await page.locator('.crm-head [data-layout="board"]').click();
    await page.waitForSelector('.crm-board');
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await page.waitForTimeout(800);
    assert.deepEqual([await colOf(moved), await stagesWith(moved) >= 2], [placedAt, true], 'the layout is kept');
    // Ctrl+Z puts it back.
    await page.evaluate(() => document.activeElement?.blur());
    await page.locator('body').press('Control+z');
    await page.waitForTimeout(800);
    assert.equal(await colOf(moved), from, 'undo puts it back');
    // Edit mode is the widget's own and starts off when it is drawn again: on once more.
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.locator('.fmd-menu [role^="menuitem"]', { hasText: 'Edit pipeline' }).click();
    await page.waitForSelector(`${TILE} [data-ov-edit="on"]`, { timeout: 3000 });
    // Off from the menu: the tools go, the boards stay.
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.locator('.fmd-menu [role^="menuitem"]', { hasText: 'Done editing' }).click();
    await page.waitForTimeout(700);
    assert.deepEqual([await page.locator(`${TILE} [data-ov-edit="off"]`).count(), await page.locator(`${TILE} .crm-ov-gap, ${TILE} [data-ov-parallel]`).count()], [1, 0], 'edit mode off');
    await stageMenu().catch(() => {});
    assert.equal(await page.locator('.fla-pop [data-fla-section="stage"]').count(), 0, 'no Stage group out of edit mode');
    await page.keyboard.press('Escape');
    assert.ok((await menuLabels(page)).includes('Edit pipeline'), 'and on again from the menu');
    assert.deepEqual(errors, []);
  } finally { Object.assign(EDIT, { editable: false, parallel: false, added: [], calls: [], restores: [], restoreFail: '', impact: null }); await browser.close(); }
});

// A click on a board opens its popover beside it (Jack, 2026-12-15): a stage's automations, an outcome's where from and
// where next, a source's routing; on the side with more room; one at a time; outside or Escape closes; a click on one of
// the board's own controls (an automation row, the stage menu) is that control's, not the popover's.
// Hovering a board brings forward exactly its own lines, each drawn whole over the rest: it starts on its source, ends
// at its destination with a head, and never runs back on itself (Jack, 2026-12-15: heads missing, lines cut off under
// others, a lane running backwards, an unrelated lost line lit).
test('the pipeline boards: hovering a board highlights exactly its own whole lines', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  try {
    Object.assign(EDIT, { editable: false, parallel: false, added: [], calls: [], links: true });
    const { page, errors } = await openPage(browser, { width: 2000, height: 1150 }, HARNESS, { boards: true });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    await page.waitForTimeout(600);
    const check = (id) => page.locator(TILE).evaluate((tile, id) => {
      const svg = tile.querySelector('.crm-ov-boards > .crm-ov-arrows'), surface = svg.parentElement;
      // What is drawn: a base line's data-from lists every source it carries into data-to.
      const want = new Set();
      for (const p of svg.querySelectorAll(':scope > path.crm-ov-bedge')) for (const f of String(p.dataset.from).split(' ').filter(Boolean)) if (f === id || p.dataset.to === id) want.add(`${f}>${p.dataset.to}`);
      // An opened pipeline's outcome also lights the exit lines above it stands for; those ends above mark it.
      const me = surface.querySelector(`[data-ov-board="${CSS.escape(id)}"]`);
      for (const e of String(me?.dataset.ovEcho || '').split(' ').filter(Boolean)) want.add(e);
      const echoWant = [...surface.querySelectorAll('[data-ov-echo]')].filter((el) => el !== me && el.dataset.ovEcho.split(' ').some((e) => e.startsWith(`${id}>`) || e.endsWith(`>${id}`) || me?.dataset.ovEcho?.split(' ').includes(e))).map((el) => el.dataset.ovBoard).sort();
      const echoGot = [...surface.querySelectorAll('.crm-ov-bd.is-echo')].map((el) => el.dataset.ovBoard).sort();
      const g = svg.querySelector(':scope > .crm-ov-hot'), lines = g ? [...g.querySelectorAll('.crm-ov-bedge')] : [], heads = g ? [...g.querySelectorAll('.crm-ov-bhead')] : [];
      const got = new Set(lines.map((p) => `${p.dataset.from}>${p.dataset.to}`));
      const S = surface.getBoundingClientRect(), box = (key) => { const el = surface.querySelector(`[data-ov-board="${CSS.escape(key)}"]`); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left - S.left, t: r.top - S.top, r: r.right - S.left, b: r.bottom - S.top }; };
      const near = (pt, b) => b && pt[0] >= b.l - 3 && pt[0] <= b.r + 3 && pt[1] >= b.t - 3 && pt[1] <= b.b + 3 && (Math.abs(pt[0] - b.l) <= 3 || Math.abs(pt[0] - b.r) <= 3 || Math.abs(pt[1] - b.t) <= 3 || Math.abs(pt[1] - b.b) <= 3);
      const bad = [];
      lines.forEach((p, i) => {
        // The points it passes, in order (a curve's control point is its corner).
        const pts = []; let at = [0, 0];
        for (const [, cmd, args] of p.getAttribute('d').matchAll(/([MLHVQ])([^MLHVQ]*)/g)) {
          const n = (args.match(/-?\d+(\.\d+)?/g) || []).map(Number);
          if (cmd === 'H') at = [n[0], at[1]]; else if (cmd === 'V') at = [at[0], n[0]];
          else if (cmd === 'Q') { pts.push([n[0], n[1]]); at = [n[2], n[3]]; } else at = [n[0], n[1]];
          pts.push(at);
        }
        const name = `${p.dataset.from}>${p.dataset.to}`;
        if (!near(pts[0], box(p.dataset.from))) bad.push(`${name}: starts off its source`);
        if (!near(pts[pts.length - 1], box(p.dataset.to))) bad.push(`${name}: ends off its destination ${JSON.stringify(pts.slice(-2))} ${JSON.stringify(box(p.dataset.to))}`);
        const h = heads[i], tip = h && (h.getAttribute('d').match(/-?\d+(\.\d+)?/g) || []).map(Number);
        if (!h || h.dataset.to !== p.dataset.to || !tip || Math.hypot(tip[2] - pts[pts.length - 1][0], tip[3] - pts[pts.length - 1][1]) > 3) bad.push(`${name}: no head at its end`);
        for (let j = 2; j < pts.length; j++) {
          const [a, b, c] = [pts[j - 2], pts[j - 1], pts[j]];
          if ((Math.abs(a[0] - b[0]) < 0.1 && Math.abs(b[0] - c[0]) < 0.1 && Math.sign(b[1] - a[1]) * Math.sign(c[1] - b[1]) < 0) || (Math.abs(a[1] - b[1]) < 0.1 && Math.abs(b[1] - c[1]) < 0.1 && Math.sign(b[0] - a[0]) * Math.sign(c[0] - b[0]) < 0)) bad.push(`${name}: runs back at ${b}`);
        }
      });
      const last = svg.lastElementChild === g;
      return { want: [...want].sort(), got: [...got].sort(), bad, last: !g || last, dim: svg.classList.contains('has-hot') === !!lines.length, echoWant, echoGot };
    }, id);
    const boards = async () => page.locator(`${TILE} .crm-ov-bseg:not(.is-gone) [data-ov-board]`).evaluateAll((els) => els.map((e) => e.dataset.ovBoard));
    const hoverAll = async () => {
      for (const id of await boards()) {
        const el = page.locator(`${TILE} [data-ov-board="${id}"]`).first();
        await el.hover({ force: true, position: { x: 10, y: 8 } });
        await page.waitForTimeout(60);
        const r = await check(id);
        assert.deepEqual(r.got, r.want, `${id}: the lines lit are its own`);
        assert.deepEqual(r.bad, [], `${id}: each lit line whole, with its head, never running back`);
        assert.ok(r.last && r.dim, `${id}: drawn above every other line`);
        assert.deepEqual(r.echoGot, r.echoWant, `${id}: the outcomes below its lines stand for are marked`);
      }
      await page.mouse.move(2, 2); await page.waitForTimeout(60);
      assert.equal(await page.locator(`${TILE} .crm-ov-hot`).count(), 0, 'leaving takes the highlight away');
    };
    await hoverAll();
    // A stage that other lines pass under, for the record.
    const second = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-stage]`).nth(1);
    await second.hover({ force: true, position: { x: 10, y: 8 } });
    await shot(page, 'boards-hover-stage');
    // With Install open: its carried lines, and its own ends paired with Install's exit lines above (Service, Lost).
    await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] [data-ov-board="oc:oc_install"] [data-ov-expand]`).click();
    await page.waitForSelector(`${TILE} .crm-ov-bseg[data-ov-level="1"]`, { timeout: 5000 }); await settle(page); await page.waitForTimeout(600);
    const echoes = await page.locator(`${TILE} [data-ov-echo]`).evaluateAll((els) => els.map((el) => [el.dataset.ovBoard, el.dataset.ovEcho]).sort());
    const ends = Object.fromEntries(echoes.map(([board, e]) => [/lost/.test(board) ? 'lost' : 'service', e]));
    assert.ok(echoes.length === 2 && ends.service === 'oc:oc_install>oc:pipeline:test_service' && /^oc:oc_install>oc:.*lost$/.test(ends.lost || ''), `Install's ends below stand for its exit lines above: ${JSON.stringify(echoes)}`);
    await hoverAll();
    const below = echoes.find(([, e]) => /test_service/.test(e))[0];
    await page.locator(`${TILE} [data-ov-board="${below}"]`).hover({ force: true, position: { x: 10, y: 8 } });
    await shot(page, 'boards-hover-echo');
    assert.deepEqual(errors, []);
  } finally { EDIT.links = false; await browser.close(); }
});

test('the pipeline boards: a click opens a board\'s popover', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  try {
    Object.assign(EDIT, { editable: false, parallel: false, added: [], calls: [] });
    const { page, errors } = await openPage(browser, { width: 2000, height: 1150 }, HARNESS, { boards: true });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    await page.waitForTimeout(600);
    const pops = () => page.locator('.fmd-layer .crm-ov-pop').count();
    const placed = () => page.locator('.fmd-layer .crm-ov-pop').evaluate((el) => el.dataset.fmdPlaced);
    const stages = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-stage]`);
    // A stage: its automations by phase, and Show these rows; on its right (more room), its board and lines forward.
    const first = stages.first(), title = (await first.locator('[data-stage-title]').innerText()).trim();
    await first.locator('.crm-ov-bd-stats').click();
    await page.waitForSelector('.fmd-layer .crm-ov-pop', { timeout: 3000 });
    assert.match(await page.locator('.crm-ov-pop h4').innerText(), new RegExp(title));
    assert.ok(await page.locator('.crm-ov-pop [data-ov-pop-auto], .crm-ov-pop .crm-ov-bd-none').count() >= 1, 'its automations');
    assert.equal(await placed(), 'right', 'the first stage: on its right');
    assert.equal(await first.evaluate((el) => el.classList.contains('is-open')), true, 'its board is marked');
    assert.equal(await page.locator(`${TILE} .crm-ov-boards.has-hot, ${TILE} svg.has-hot, ${TILE} .has-hot`).count() >= 1, true, 'its lines forward');
    await shot(page, 'boards-pop-stage');
    // Another board: still one popover; the last stage opens on its left.
    const last = stages.last();
    await last.locator('.crm-ov-bd-stats').click();
    await page.waitForTimeout(250);
    assert.equal(await pops(), 1, 'one at a time');
    assert.equal(await placed(), 'left', 'the last stage: on its left');
    // Escape closes; outside closes.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await pops(), 0, 'Escape closes');
    await first.locator('.crm-ov-bd-stats').click();
    await page.waitForSelector('.fmd-layer .crm-ov-pop');
    await page.mouse.click(4, 600);
    await page.waitForTimeout(200);
    assert.equal(await pops(), 0, 'outside closes');
    // Show these rows narrows the list widget.
    await first.locator('.crm-ov-bd-stats').click();
    await page.locator('.crm-ov-pop [data-ov-pop-rows]').click();
    await page.waitForSelector('.crm-ov-focus', { timeout: 5000 });
    assert.ok((await page.locator('.crm-ov-focus').innerText()).includes(title), 'the list shows that stage');
    await page.locator('[data-ov-clear-focus]').click();
    await page.waitForFunction(() => !document.querySelector('.crm-ov-focus'));
    // A control on the board is the control's: the stage menu opens its menu, no popover.
    await first.locator('.fm-stage-menu [data-fla-button]').click();
    await page.waitForTimeout(300);
    assert.equal(await pops(), 0, 'the stage menu is not a popover click');
    await page.keyboard.press('Escape');
    // A hand-off: where its leads come from, and Open <pipeline>.
    const hand = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-bd.is-outcome.is-pipeline`).first();
    await hand.locator('.crm-ov-bd-head').click({ position: { x: 12, y: 8 } });
    await page.waitForSelector('.fmd-layer .crm-ov-pop', { timeout: 3000 });
    const handText = await page.locator('.crm-ov-pop').innerText();
    assert.ok(/Leads come here from/i.test(handText), `a hand-off's popover: ${handText}`);
    await shot(page, 'boards-pop-handoff');
    if (await page.locator('.crm-ov-pop [data-ov-pop-open]').count()) {
      await page.locator('.crm-ov-pop [data-ov-pop-open]').click();
      await page.waitForSelector(`${TILE} .crm-ov-bseg[data-ov-level="1"]`, { timeout: 5000 });
    }
    // A lead source: where its leads go.
    await page.keyboard.press('Escape');
    const src = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-src[data-ov-source]`).first();
    await src.click();
    await page.waitForSelector('.fmd-layer .crm-ov-pop', { timeout: 3000 });
    assert.ok(await page.locator('.crm-ov-pop .crm-ov-pop-note, .crm-ov-pop [data-ov-pop-form]').count() >= 1, 'where its leads go');
    assert.equal(await placed(), 'right', 'a source: on its right');
    // Its routing form loads after it opens and can be tall: it is placed again, still beside the board, wider than a
    // stage's, inside the window and scrolling inside.
    await page.locator('.fmd-layer .crm-ov-pop').evaluate((el) => { const filler = document.createElement('div'); filler.style.height = '1400px'; filler.dataset.testFiller = ''; (el.querySelector('.crm-ov-pop-body') || el).appendChild(filler); });
    await page.waitForTimeout(300);
    const tall = await page.evaluate(() => { const p = document.querySelector('.fmd-layer .crm-ov-pop').getBoundingClientRect(), b = document.querySelector('.crm-ov-src.is-open').getBoundingClientRect(); return { side: document.querySelector('.fmd-layer .crm-ov-pop').dataset.fmdPlaced, top: p.top, bottom: p.bottom, vh: innerHeight, beside: p.left >= b.right - 1, width: Math.round(p.width) }; });
    assert.ok(tall.side === 'right' && tall.beside && tall.top >= 0 && tall.bottom <= tall.vh && tall.width >= 420, `a tall source popover stays beside and inside: ${JSON.stringify(tall)}`);
    await shot(page, 'boards-pop-source');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  } finally { Object.assign(EDIT, { editable: false, parallel: false, added: [], calls: [] }); await browser.close(); }
});

// The phone layout (a widget under 560 px wide): one column down the page, nothing sideways and nothing scrolling inside
// the widget; sources a block per destination; parallel boards tiled at most three a row in as few rows as can be; cards as
// trays.
test('the pipeline boards: the phone layout', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  try {
    for (const n of [3, 4, 7]) {
      EDIT.handoffs = n; EDIT.editable = n === 4;
      const { page, errors } = await openPage(browser, { width: 375, height: 812 }, HARNESS, { boards: true });
      await pickView(page, 'Pipeline');
      await page.waitForSelector('.crm-board');
      await settle(page);
      await page.locator('.crm-head [data-layout="overview"]').click();
      await page.waitForSelector(`${TILE} .crm-ov-phone`, { timeout: 20000 });
      await settle(page);
      await page.waitForTimeout(700);
      const got = await page.evaluate((T) => {
        const t = document.querySelector(T), body = t.querySelector('.fmd-body') || t, phone = t.querySelector('.crm-ov-phone');
        const rows = [...phone.querySelectorAll('.crm-ov-prow')].filter((r) => r.querySelector('.crm-ov-bd.is-pipeline')).map((r) => r.querySelectorAll(':scope > .crm-ov-bd').length);
        const items = [...phone.querySelectorAll('.crm-ov-psrc [data-ov-count]')];
        const boards = [...phone.querySelectorAll('.crm-ov-bd')].map((b) => b.getBoundingClientRect());
        return {
          page: document.documentElement.scrollWidth - innerWidth, tile: t.scrollWidth - t.clientWidth,
          inner: Math.max(...[...t.querySelectorAll('*')].map((e) => getComputedStyle(e).overflowY !== 'visible' && e.clientHeight > 2 ? e.scrollHeight - e.clientHeight : 0)),
          handoffRows: rows, groups: phone.querySelectorAll('.crm-ov-psrc').length, titles: phone.querySelectorAll('.crm-ov-psrc h6').length, sum: items.reduce((n, e) => n + Number(e.dataset.ovCount), 0),
          outside: boards.filter((r) => r.left < -1 || r.right > innerWidth + 1).length, clipped: Math.round(phone.getBoundingClientRect().bottom - t.getBoundingClientRect().bottom), phoneH: phone.offsetHeight, tileH: t.offsetHeight, arrows: phone.querySelectorAll('.crm-ov-arrows .crm-ov-phead').length
        };
      }, TILE);
      const expect = { 3: [3], 4: [2, 2], 7: [3, 2, 2] }[n];
      assert.deepEqual([got.page <= 0, got.tile <= 0, got.outside, got.handoffRows, got.clipped <= 0], [true, true, 0, expect, true], `${n} hand-offs at 375: ${JSON.stringify(got)}`);
      await shot(page, `phone-${n}`);
      if (n === 7 && SHOTS) {
        // The whole column in one picture (a window as tall as the page).
        const tall = 1500;
        await page.setViewportSize({ width: 375, height: Math.min(4000, tall + 40) });
        await page.waitForTimeout(500);
        await shot(page, 'phone-7-full');
        await page.setViewportSize({ width: 375, height: 812 });
        await page.waitForTimeout(400);
      }
      assert.ok(got.inner <= 1, `no scrolling inside the widget: ${JSON.stringify(got)}`);
      assert.ok(got.groups >= 1 && got.titles === 0 && got.sum === sourceTotal && got.arrows >= 3, `sources bundled, no "To …" titles, arrows drawn: ${JSON.stringify(got)}`);
      if (n === 7) {
        // GP-669: a hand-off opened from the first of its rows carries on round the edge, never through the boards
        // below it; no phone line crosses a board.
        await page.locator(`${TILE} .crm-ov-phone .crm-ov-prow:has(.crm-ov-bd.is-pipeline)`).first().locator('[data-ov-expand]').last().click();
        await page.waitForSelector(`${TILE} .crm-ov-phone [data-ov-level="1"]`, { timeout: 5000 });
        await page.waitForTimeout(700);
        const cross = await page.evaluate(phoneLinesThroughBoards, TILE);
        if (SHOTS) {
          await page.setViewportSize({ width: 375, height: 2600 });
          await page.waitForTimeout(500);
          await shot(page, 'phone-7-carry');
          await page.setViewportSize({ width: 375, height: 812 });
          await page.waitForTimeout(400);
        }
        assert.ok(cross.carry >= 2, `the carry is drawn: ${JSON.stringify(cross)}`);
        assert.deepEqual(cross.through, [], 'no phone line goes through a board');
        assert.deepEqual(cross.seams, [[true, true, true]], `the seam is a line across, with room around it: ${JSON.stringify(cross)}`);
      }
      if (n === 3) {
        // The ⋯ menu is a bottom tray; a tap on a board pops nothing (no cards).
        await page.locator(`${TILE} [data-fmd-menu]`).click();
        await page.waitForSelector('.fmd-menu.fmd-tray', { timeout: 5000 });
        await page.waitForTimeout(400);
        const tray = await page.locator('.fmd-menu.fmd-tray').evaluate((c) => { const r = c.getBoundingClientRect(); return { left: Math.round(r.left), wide: r.width >= innerWidth - 20, bottom: Math.round(r.bottom) }; });
        assert.deepEqual(tray, { left: 0, wide: true, bottom: 812 }, `the menu is a bottom tray across the page (a scrollbar may take the edge)`);
        await shot(page, 'phone-menu');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.fmd-menu', { state: 'detached', timeout: 3000 });
        await page.locator(`${TILE} .crm-ov-phone [data-ov-stage] .crm-ov-bd-head`).first().click();
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.crm-ov-card, .fmd-layer .fmd-pop').count(), 0, 'no card on a tap');
        // GP-670, GP-673: a source placed by hand in the first stage's column (desktop "Placing boards by hand") takes its
        // bundle (every source that goes to the same place) into that stage's row: one dashed block, out of the sources
        // row, its own line's start, and a tap on a source opens its tray.
        const where = await page.evaluate((T) => {
          const ph = document.querySelector(T).querySelector('.crm-ov-phone'), src = [...ph.querySelectorAll('.crm-ov-psrc [data-ov-source]')].pop();
          return { template: ph.querySelector('.crm-ov-plevel[data-ov-level="0"]').dataset.ovSeg.split('|').slice(1).join('|'), source: src.dataset.ovSource, label: src.querySelector('span').textContent, bundle: src.closest('[data-ov-board]').dataset.ovBoard, size: src.closest('.crm-ov-psrc').querySelectorAll('[data-ov-source]').length, stage: ph.querySelector('.crm-ov-prow:not(.is-sources) [data-ov-board^="st:"]').dataset.ovBoard };
        }, TILE);
        const def = { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'overview', columns: [], search: '', description: '',
          overview: { widgets: [{ id: 'w1', kind: 'pipeline', style: 'board', span: 12, options: { layout: { [where.template]: { [where.stage]: { c: 1, o: 0 }, [where.source]: { c: 1, o: 1 } } } } }] } };
        const made = await app.inject({ method: 'POST', url: `/v1/crm/organizations/${orgId}/views`, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-csrf-token': session.csrf }, payload: { collection: 'opportunities', name: 'GP-670 placed source', visibility: 'private', definition: def } });
        assert.equal(made.statusCode, 201, made.body);
        const placed = await openPage(browser, { width: 375, height: 812 }, HARNESS, { boards: true });
        await pickView(placed.page, 'GP-670 placed source');
        await placed.page.waitForSelector(`${TILE} .crm-ov-phone .crm-ov-prow:not(.is-sources) > .crm-ov-psrc`, { timeout: 20000 });
        await placed.page.waitForTimeout(500);
        const tile = await placed.page.evaluate(([T, w]) => {
          const ph = document.querySelector(T).querySelector('.crm-ov-phone'), el = ph.querySelector(`[data-ov-board="${w.bundle}"]`), row = el.parentElement;
          return { dashed: getComputedStyle(el).borderLeftStyle, withStage: !!row.querySelector(`[data-ov-board="${w.stage}"]`), size: el.querySelectorAll('[data-ov-source]').length, has: !!el.querySelector(`[data-ov-source="${w.source}"]`), blocks: ph.querySelectorAll(`.crm-ov-psrc`).length, outcomes: ph.querySelectorAll(`.crm-ov-bd.is-outcome[data-ov-outcome="undefined"]`).length };
        }, [TILE, where]);
        assert.deepEqual(tile, { dashed: 'dashed', withStage: true, size: where.size, has: true, blocks: 1, outcomes: 0 }, `the placed source's bundle is one block beside its stage: ${JSON.stringify(tile)}`);
        await placed.page.locator(`${TILE} [data-ov-board="${where.bundle}"] [data-ov-source="${where.source}"]`).click();
        await placed.page.waitForSelector('.fmd-layer .crm-ov-pop', { timeout: 5000 });
        assert.match(await placed.page.locator('.fmd-layer .crm-ov-pop h4').first().textContent(), new RegExp(where.label), 'a tap opens the source\'s tray');
        await shot(placed.page, 'phone-placed-source');
        assert.deepEqual(placed.errors, []);
        await placed.page.close();
        // GP-673: sources that go to different places are separate blocks with no "To …" title; one that skips the first
        // stage stands in line with that stage (in its row), its arrow into the stage it feeds.
        EDIT.deepSource = true;
        try {
          const deep = await openPage(browser, { width: 375, height: 812 }, HARNESS, { boards: true });
          await pickView(deep.page, 'Pipeline');
          await deep.page.waitForSelector('.crm-board');
          await settle(deep.page);
          await deep.page.locator('.crm-head [data-layout="overview"]').click();
          await deep.page.waitForSelector(`${TILE} .crm-ov-phone .crm-ov-prow:not(.is-sources) > .crm-ov-psrc`, { timeout: 20000 });
          await deep.page.waitForTimeout(700);
          const blocks = await deep.page.evaluate((T) => {
            const ph = document.querySelector(T).querySelector('.crm-ov-phone'), svg = ph.querySelector('.crm-ov-arrows').getBoundingClientRect();
            const heads = [...ph.querySelectorAll('.crm-ov-arrows .crm-ov-phead')].map((h) => h.getBoundingClientRect()).map((r) => ({ x: (r.left + r.right) / 2, y: r.bottom }));
            const second = ph.querySelectorAll('.crm-ov-prow:not(.is-sources)')[1]?.querySelector('[data-ov-board^="st:"]')?.getBoundingClientRect();
            return {
              list: [...ph.querySelectorAll('.crm-ov-psrc')].map((b) => ({ top: !!b.closest('.is-sources'), withStage: !!b.parentElement.querySelector('[data-ov-board^="st:"]'), n: b.querySelectorAll('[data-ov-source]').length })),
              titles: ph.querySelectorAll('.crm-ov-psrc h6').length, sum: [...ph.querySelectorAll('.crm-ov-psrc [data-ov-count]')].reduce((n, e) => n + Number(e.dataset.ovCount), 0),
              into: !!second && heads.some((h) => Math.abs(h.y - second.top) < 4 && h.x > second.left && h.x < second.right)
            };
          }, TILE);
          if (SHOTS) await shot(deep.page, 'phone-source-blocks');
          assert.deepEqual(blocks, { list: [{ top: true, withStage: false, n: SOURCE_COUNT - 2 }, { top: false, withStage: true, n: 2 }], titles: 0, sum: sourceTotal, into: true }, `a block per destination: ${JSON.stringify(blocks)}`);
          assert.deepEqual(deep.errors, []);
          await deep.page.close();
        } finally { EDIT.deepSource = false; }
      }
      if (n === 4) {
        // Edit mode on a phone (turned on from the ⋯ menu): every + is shown (no hover), and one puts a placeholder board in the column.
        await page.locator(`${TILE} [data-fmd-menu]`).click();
        await page.locator('.fmd-menu [role^="menuitem"]', { hasText: 'Edit pipeline' }).click();
        await page.waitForSelector(`${TILE} [data-ov-edit="on"]`, { timeout: 3000 });
        await page.waitForTimeout(400);
        const tools = await page.evaluate((T) => { const ph = document.querySelector(T).querySelector('.crm-ov-phone'); return { ins: ph.querySelectorAll('.crm-ov-pins[data-ov-insert]').length, par: ph.querySelectorAll('.crm-ov-ppar[data-ov-parallel]').length, names: ph.querySelectorAll('.fm-stage-menu [data-fla-button]').length }; }, TILE);
        assert.ok(tools.ins >= 2 && tools.par >= 2 && tools.names >= 3, `phone edit tools: ${JSON.stringify(tools)}`);
        await page.locator(`${TILE} .crm-ov-pins`).first().click();
        await page.waitForSelector(`${TILE} .crm-ov-phone .crm-ov-bd.is-draft [data-ov-draft-name]:focus`, { timeout: 5000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'the placeholder adds nothing sideways');
        await page.waitForTimeout(400);
        await shot(page, 'phone-edit-insert');
        await page.keyboard.press('Escape');
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { EDIT.handoffs = 3; EDIT.editable = false; await browser.close(); }
});

// Sources never make the pipeline scroll (3, 8 and 15 of them in a short widget) and their rows add up; every hand-off
// has its own colour and icon; Pipeline alone fills the height (Auto stacks there, Below always stacks, a new choice
// applies at once); a menu closes the hover cards and none opens over it.
test('the pipeline boards: sources fit, colours, Pipeline alone fills and stacks, one popover at a time', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  const open = async (n, size) => {
    SOURCE_COUNT = n;
    const opened = await openPage(browser, size, HARNESS, { boards: true });
    const page = opened.page;
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    await page.waitForTimeout(900);
    return opened;
  };
  const sources = (page) => page.locator(TILE).evaluate((tile) => {
    const sc = tile.querySelector('.crm-ov-scroll'), rows = [...tile.querySelectorAll('.crm-ov-bseg[data-ov-level="0"] .crm-ov-src:not(.is-entry)')];
    return { inner: sc.scrollHeight - sc.clientHeight, rows: rows.length, groups: rows.filter((r) => r.classList.contains('is-group')).length, more: rows.filter((r) => r.classList.contains('is-more')).length, sum: rows.reduce((n, r) => n + Number(r.dataset.ovCount || 0), 0), spills: rows.filter((r) => r.getBoundingClientRect().bottom > r.closest('.crm-ov-bseg').getBoundingClientRect().bottom + 1).length, arrows: tile.querySelectorAll('.crm-ov-bedge').length };
  });
  try {
    for (const n of [3, 8, 15]) {
      const { page, errors } = await open(n, { width: 1600, height: 700 });
      const s = await sources(page);
      await shotTile(page, `boards-sources-${n}`);
      assert.deepEqual([s.inner <= 1, s.spills, s.sum], [true, 0, sourceTotal], `${n} sources: no scrolling, every lead counted once ${JSON.stringify(s)}`);
      if (n === 3) assert.equal(s.rows, 3, 'three sources: three rows');
      if (n === 15) {
        assert.ok(s.groups + s.more > 0, `fifteen sources fold into groups or "+N more": ${JSON.stringify(s)}`);
        // They fold only when one more row would not fit the row band (the lowest board or stack beside them).
        const fit = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg) => {
          const col = seg.querySelector(':scope > .is-sources'), top = col.getBoundingClientRect().top;
          let band = 0; for (const c of seg.querySelectorAll(':scope > .crm-ov-bcol:not(.is-sources)')) for (const b of c.children) band = Math.max(band, b.getBoundingClientRect().bottom - top);
          return { band: Math.floor(band), rows: col.querySelectorAll('.crm-ov-src').length };
        });
        assert.ok(fit.rows * 36 - 8 <= fit.band + 1 && (fit.rows + 1) * 36 - 8 > fit.band, `as many rows as the band holds: ${JSON.stringify(fit)}`);
        // A board drawn taller than its level's estimate (BBB's Appointment, a stack under First call): the sources take
        // the room it makes.
        await page.addStyleTag({ content: `.crm-ov-bseg[data-ov-level="0"] > .crm-ov-bcol:not(.is-sources) > .crm-ov-bd[data-ov-board^="st:"]{min-height:${fit.band + 150}px}` });
        await page.setViewportSize({ width: 1601, height: 700 }); await page.waitForTimeout(900);
        const tall = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg) => {
          const col = seg.querySelector(':scope > .is-sources'), top = col.getBoundingClientRect().top;
          let band = 0; for (const c of seg.querySelectorAll(':scope > .crm-ov-bcol:not(.is-sources)')) for (const b of c.children) band = Math.max(band, b.getBoundingClientRect().bottom - top);
          return { band: Math.floor(band), rows: col.querySelectorAll('.crm-ov-src').length };
        });
        assert.ok(tall.rows > fit.rows && tall.rows * 36 - 8 <= tall.band + 1 && 15 * 36 - 8 > tall.band, `a taller row band shows more sources, folding only what does not fit: ${JSON.stringify({ fit, tall })}`);
        await shotTile(page, 'boards-sources-band');
        await page.setViewportSize({ width: 1600, height: 700 }); await page.waitForTimeout(600);
        // An overflow row leads with "+N more" (N its sources), never with a source's name.
        const folded = await page.locator(`${TILE} .crm-ov-src.is-more .crm-ov-src-title, ${TILE} .crm-ov-src.is-group .crm-ov-src-title`).allInnerTexts();
        assert.ok(folded.length && folded.every((t) => /^\+\d+ more( → .+)?$/.test(t.trim())), `overflow rows read "+N more": ${JSON.stringify(folded)}`);
        // Its popover lists the folded sources; one with routing opens its routing form in place, and back returns. (The
        // CRM bundle loads the automation editor; this harness loads it here.)
        if (!(await page.evaluate(() => !!window.FirstMateAutomationEditor?.mount))) { await page.addScriptTag({ url: '/libraries/automation-editor/automation-editor.js' }); await page.waitForFunction(() => !!window.FirstMateAutomationEditor?.mount); }
        const foldedRow = page.locator(`${TILE} .crm-ov-src.is-more, ${TILE} .crm-ov-src.is-group`).first();
        // Seen first: a scroll that is still going closes the popover it would open.
        await foldedRow.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
        await foldedRow.click();
        await page.waitForSelector('.fmd-layer .crm-ov-pop', { timeout: 3000 });
        const picks = page.locator('.fmd-layer .crm-ov-pop [data-ov-pop-member]');
        assert.ok(await picks.count() > 0, 'folded sources with routing are buttons');
        const n0 = await page.locator('.fmd-layer .crm-ov-pop .crm-ov-pop-list li').count();
        await picks.first().click();
        await page.waitForSelector('.fmd-layer .crm-ov-pop [data-ov-pop-form]', { timeout: 3000 });
        assert.equal(await page.locator('.fmd-layer .crm-ov-pop [data-ov-pop-back]').count(), 1, 'a way back to the list');
        await page.locator('.fmd-layer .crm-ov-pop [data-ov-pop-back]').click();
        assert.equal(await page.locator('.fmd-layer .crm-ov-pop .crm-ov-pop-list li').count(), n0, 'back: the list again');
        await page.keyboard.press('Escape');
      }
      if (n === 8) {
        // Hand-offs: each its own colour (Install's from the map, the others distinct fallbacks) and icon.
        const hands = await page.locator(`${TILE} .crm-ov-bd.is-outcome.is-pipeline`).evaluateAll((list) => list.map((e) => ({ color: e.style.getPropertyValue('--stage-color'), icon: e.querySelector('.crm-ov-bd-title i')?.className || '', id: e.dataset.ovOutcome })));
        assert.equal(new Set(hands.map((h) => h.color)).size, hands.length, `a colour each: ${JSON.stringify(hands)}`);
        const install = hands.find((h) => /test_install/.test(h.id));
        assert.deepEqual([install?.color, /fa-house-chimney/.test(install?.icon || '')], ['#dc2626', true], `Install's own colour and icon: ${JSON.stringify(install)}`);
        // One order in every form: most leads first, ties by label; collapsing never reorders, "+N more" is last.
        const order = () => page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-src`).evaluateAll((list) => list.map((e) => ({ label: e.querySelector('.crm-ov-src-title').innerText.trim(), count: Number(e.dataset.ovCount), folded: e.matches('.is-group, .is-more'), more: e.matches('.is-more') })));
        const sorted = (rows) => rows.every((r, i) => !i || rows[i - 1].count > r.count || (rows[i - 1].count === r.count && rows[i - 1].label.localeCompare(r.label) <= 0));
        const before = await order();
        await page.setViewportSize({ width: 1600, height: 520 });
        await page.waitForTimeout(900);
        const after = await order();
        await page.setViewportSize({ width: 1600, height: 700 });
        await page.waitForTimeout(900);
        const singles = after.filter((r) => !r.folded), firstFolded = after.findIndex((r) => r.folded);
        assert.ok(sorted(before.filter((r) => !r.folded)) && sorted(singles), `sorted by count: ${JSON.stringify({ before, after })}`);
        assert.deepEqual(singles.map((r) => r.label), before.filter((r) => singles.some((s) => s.label === r.label)).map((r) => r.label), 'collapsing keeps the order');
        assert.ok(firstFolded < 0 || after.slice(firstFolded).every((r) => r.folded), 'folded rows come after the single ones');
        assert.ok(!after.some((r) => r.more) || after.at(-1).more, '"+N more" is last');
      }
      assert.deepEqual(errors, []);
      await page.close();
    }

    SOURCE_COUNT = 8;
    const { page, errors } = await open(8, { width: 1600, height: 1300 });
    for (const kind of ['schedule', 'summary', 'list', 'automations']) {
      if (!await page.locator(`.fmd-tile[data-kind="${kind}"]`).count()) continue;
      await page.locator(`.fmd-tile[data-kind="${kind}"] [data-fmd-menu]`).click();
      await page.locator('.fmd-menu [data-fmd-remove-item]').click();
      await page.waitForTimeout(500);
    }
    await page.locator(`${TILE} [data-ov-expand="0|pipeline:test_install"]`).click();
    await page.waitForTimeout(1400);
    await page.mouse.move(2, 2);
    const alone = () => page.evaluate((T) => {
      const t = document.querySelector(T), root = t.closest('.fmd'), sc = t.querySelector('.crm-ov-scroll');
      return { tiles: root.querySelectorAll('.fmd-tile').length, fill: root.classList.contains('is-fill'), below: Math.round(root.getBoundingClientRect().bottom - t.getBoundingClientRect().bottom), wrapped: t.querySelectorAll('.crm-ov-bseg.is-wrapped').length, mode: t.querySelector('[data-ov-open]')?.dataset.ovOpen, inner: sc.scrollHeight - sc.clientHeight };
    }, TILE);
    const tall = await alone();
    await shotTile(page, 'boards-alone-auto');
    assert.deepEqual([tall.tiles, tall.fill, tall.below <= 24, tall.wrapped, tall.mode, tall.inner <= 1], [1, true, true, 1, 'below', true], `alone, tall: fills the height and Auto stacks ${JSON.stringify(tall)}`);
    await page.setViewportSize({ width: 1600, height: 760 });
    await page.waitForTimeout(900);
    await pickOpen(page, TILE, 'below');
    const forced = await alone();
    assert.deepEqual([forced.wrapped, forced.mode, forced.inner <= 1, forced.below <= 24], [1, 'below', true, true], `Below always stacks ${JSON.stringify(forced)}`);
    await pickOpen(page, TILE, 'right');
    const right = await alone();
    assert.deepEqual([right.wrapped, right.mode], [0, 'right'], `a new choice applies at once ${JSON.stringify(right)}`);
    await page.locator(`${TILE} [data-fmd-menu]`).click();
    await page.waitForSelector('.fmd-menu [data-fmd-pick]');
    await shot(page, 'boards-menu');
    await page.mouse.click(4, 4);
    await page.waitForSelector('.fmd-menu', { state: 'detached', timeout: 3000 });
    await page.waitForTimeout(200);

    // No popup on any board: sources, stages, outcomes, hand-offs, automation rows (Jack, 2026-12-15).
    await page.locator(`${TILE} .crm-ov-boards-scroll`).evaluate((sc) => { sc.scrollLeft = 0; });
    await page.waitForTimeout(300);
    for (const sel of ['.crm-ov-src', '.crm-ov-bd[data-ov-stage] > .crm-ov-bd-head', '.crm-ov-bd.is-outcome', '.crm-ov-bd-row']) {
      const el = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"] ${sel}`).first();
      if (!(await el.count())) continue;
      await el.hover();
      await page.waitForTimeout(350);
      assert.equal(await page.locator('.crm-ov-card, .fmd-layer .fmd-pop').count(), 0, `no popup on ${sel}`);
    }
    await page.mouse.move(2, 2);
    assert.deepEqual(errors, []);
  } finally { SOURCE_COUNT = 8; await browser.close(); }
});

/** The overview's numbers: page scroll, the empty band under the last row, each tile's height. */
const fillState = (page) => page.evaluate(() => {
  const content = document.querySelector('.crm-content'), root = content.querySelector('.crm-ov'), c = content.getBoundingClientRect();
  const tiles = [...root.querySelectorAll('.fmd-tile')].map((t) => ({ kind: t.dataset.kind, min: t.classList.contains('is-min'), h: Math.round(t.getBoundingClientRect().height), bottom: Math.round(t.getBoundingClientRect().bottom), key: t.querySelector('[data-fmd-key]')?.textContent || '' }));
  const foot = root.querySelector('.fmd-grid').getBoundingClientRect();
  const sum = root.querySelector('.fmd-tile[data-kind="summary"]:not(.is-min) .fmd-body'), listBody = root.querySelector('.fmd-tile[data-kind="list"]:not(.is-min) .fmd-body');
  const summary = sum ? { inner: sum.scrollHeight - sum.clientHeight, compact: !!sum.querySelector('.crm-ov-stats.is-compact'), hidden: [...sum.querySelectorAll('.crm-ov-stat')].filter((s) => s.getBoundingClientRect().bottom > sum.getBoundingClientRect().bottom + 1).length } : null;
  const listRows = listBody ? [...listBody.querySelectorAll('.crm-ov-row')].filter((r) => r.getBoundingClientRect().bottom <= listBody.getBoundingClientRect().bottom + 1).length : 0;
  return { summary, listRows, fill: root.classList.contains('is-fill'), scroll: content.scrollHeight - content.clientHeight, page: document.documentElement.scrollHeight - innerHeight, band: Math.round(c.bottom - foot.bottom), tiles };
});

// GP-773: three open pipelines. Neither one long row nor a stack too low to read: the first keeps the full height and the
// ones opened from it stand on top of each other to its right, with a mini map under them while they scroll sideways.
test('the pipeline boards: three open pipelines stand beside and below, with a mini map (GP-773)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]', MINI = `${TILE} .crm-ov-mini`;
  try {
    const def = { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'overview', columns: [], search: '', description: '', overview: { widgets: [{ id: 'w1', kind: 'pipeline', style: 'board', span: 12 }] } };
    await inject('POST', `/v1/crm/organizations/${orgId}/views`, { collection: 'opportunities', name: 'GP-773 pipelines', visibility: 'private', definition: def });
    const { page, errors } = await openPage(browser, { width: 1300, height: 760 }, HARNESS, { boards: true });
    await pickView(page, 'GP-773 pipelines');
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    const press = async (at) => { await page.locator(`${TILE} [data-ov-expand="${at}"]`).click(); await page.mouse.move(2, 2); await page.waitForTimeout(900); };
    const read = () => page.evaluate((T) => {
      const tile = document.querySelector(T), sc = tile.querySelector('.crm-ov-boards-scroll'), map = tile.querySelector('.crm-ov-mini'), o = tile.querySelector('.crm-ov-arrows').getBoundingClientRect();
      const boards = [...tile.querySelectorAll('.crm-ov-bseg [data-ov-board]')].map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.ovBoard, l: r.left - o.left + 2, r: r.right - o.left - 2, t: r.top - o.top + 2, b: r.bottom - o.top - 2 }; });
      // The opened hand-offs' lines, sampled along their length: never inside a board.
      const through = [...tile.querySelectorAll('.crm-ov-bedge.is-carry')].flatMap((p) => { const n = p.getTotalLength(); return Array.from({ length: Math.ceil(n / 4) }, (_, i) => p.getPointAtLength(i * 4)).flatMap((pt) => boards.filter((b) => pt.x > b.l && pt.x < b.r && pt.y > b.t && pt.y < b.b).map((b) => `${p.dataset.from}>${p.dataset.to} in ${b.id}`)); });
      const segs = [...tile.querySelectorAll('.crm-ov-bseg')].map((el) => ({ l: el.offsetLeft, t: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }));
      return { mode: tile.querySelector('[data-ov-open]').dataset.ovOpen, segs, left: Math.round(sc.scrollLeft), max: sc.scrollWidth - sc.clientWidth, inner: sc.scrollHeight - sc.clientHeight, page: document.documentElement.scrollHeight - innerHeight,
        carry: tile.querySelectorAll('.crm-ov-bedge.is-carry').length, through: [...new Set(through)], map: !!map && !map.hidden, names: map ? [...map.querySelectorAll('[data-ov-mini] > span')].map((x) => x.textContent) : [], now: Number(map?.getAttribute('aria-valuenow')) };
    }, TILE);
    await press('0|pipeline:test_install');
    await press('1|pipeline:test_warranty');
    const three = await read(), [first, second, third] = three.segs;
    await shotTile(page, 'boards-three-beside');
    assert.deepEqual([three.mode, three.segs.length, three.inner <= 1, three.page <= 0, three.through, three.carry >= 2], ['beside', 3, true, true, [], true], `three levels: ${JSON.stringify(three)}`);
    assert.ok(second.l > first.l + first.w && third.l === second.l && third.t > second.t + second.h, `the first alone, the others stacked to its right: ${JSON.stringify(three.segs)}`);
    assert.ok(Math.abs(first.t + first.h - third.t - third.h) <= 2, `both columns the full height: ${JSON.stringify(three.segs)}`);
    assert.ok(three.max > 0 && three.left > 0 && three.map, `scrolled to what opened, with the map: ${JSON.stringify(three)}`);
    assert.deepEqual(three.names.slice(1), ['Install', 'Warranty'], 'the map names every open pipeline');
    assert.equal((await pickOpen(page, TILE, 'auto'))[0][1], 'now: to the right, stacked', 'the menu says what Auto is doing');

    // The map: drag its frame, press beside it, the keys. The boards follow and no arrow is routed again.
    const lines = () => page.locator(`${TILE} .crm-ov-arrows`).evaluate((svg) => svg.innerHTML);
    const arrows = await lines(), view = await page.locator(`${MINI} .crm-ov-mini-view`).boundingBox(), map = await page.locator(MINI).boundingBox();
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await page.mouse.down();
    await page.mouse.move(view.x - map.width, view.y + 4, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    assert.deepEqual([(await read()).left, (await read()).now], [0, 0], 'the frame dragged to the start');
    await page.mouse.click(map.x + map.width - 6, map.y + map.height / 2);
    await page.waitForTimeout(700);
    const end = await read();
    assert.ok(Math.abs(end.left - end.max) <= 1 && end.now === 100, `pressed at its end: ${JSON.stringify(end)}`);
    await page.locator(MINI).focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(700);
    assert.equal((await read()).left, 0, 'Home');
    assert.equal(await lines(), arrows, 'scrolling routes nothing again');

    // Tall enough for all three to be read: one stack, nothing sideways and no map.
    await page.setViewportSize({ width: 1300, height: 1300 });
    await page.waitForTimeout(1200);
    const tall = await read();
    await shotTile(page, 'boards-three-tall');
    assert.deepEqual([tall.mode, tall.max <= 0, tall.map, tall.inner <= 1, tall.through], ['below', true, false, true, []], `tall: ${JSON.stringify(tall)}`);
    // Always to the right is still one row, now with the map.
    await pickOpen(page, TILE, 'right');
    const row = await read();
    assert.deepEqual([row.mode, new Set(row.segs.map((x) => x.t)).size, row.map, row.through], ['right', 1, true, []], `to the right: ${JSON.stringify(row)}`);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// Jack, 2026-12-31: two stacked, a third opened and closed again left the two side by side. Checked where two only just
// stack, which is where it went wrong: the lowest such height is found first, then a few just above it.
test('the pipeline boards: closing the third pipeline puts the two back as they were (GP-773)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  try {
    const def = { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'overview', columns: [], search: '', description: '', overview: { widgets: [{ id: 'w1', kind: 'pipeline', style: 'board', span: 12 }] } };
    await inject('POST', `/v1/crm/organizations/${orgId}/views`, { collection: 'opportunities', name: 'GP-773 closing', visibility: 'private', definition: def });
    const { page, errors } = await openPage(browser, { width: 1300, height: 760 }, HARNESS, { boards: true });
    await pickView(page, 'GP-773 closing');
    await page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    await settle(page);
    const press = async (at) => { await page.locator(`${TILE} [data-ov-expand="${at}"]`).click(); await page.mouse.move(2, 2); await page.waitForTimeout(450); };
    const how = () => page.evaluate((T) => { const tile = document.querySelector(T); return `${tile.querySelector('[data-ov-open]').dataset.ovOpen} ${tile.querySelectorAll('.crm-ov-bseg:not(.is-gone)').length}`; }, TILE);
    const at = async (height) => { await page.setViewportSize({ width: 1300, height }); await page.waitForTimeout(300); };
    const SECOND = '0|pipeline:test_install', THIRD = '1|pipeline:test_warranty';
    let low = 600, high = 1000;
    while (high - low > 8) {
      const mid = Math.round((low + high) / 2);
      await at(mid); await press(SECOND);
      if (await how() === 'below 2') high = mid; else low = mid;
      await press(SECOND);
    }
    assert.ok(low > 600 && high < 1000, `two stack from some height on: ${low} to ${high}`);
    for (const height of [high, high + 12, low - 8]) {
      await at(height); await press(SECOND);
      const two = await how();
      await press(THIRD);
      const three = await how();
      await press(THIRD);
      assert.deepEqual([three.endsWith(' 3'), await how()], [true, two], `at ${height}: ${two}, then ${three}`);
      assert.equal(two, height >= high ? 'below 2' : 'right 2', `two at ${height}`);
      await press(SECOND);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the pipeline boards: sources placed under a stage unfold there, and the column counts only its own (BBB Roofing 2)', async () => {
  // Jack, 2026-12-17: six sources into First call, two into Appointment whose group he placed under First call, and a
  // taller board in the second column. Nothing may fold while the row band has room: the column's budget counts only the
  // sources in it, and the placed slot grows down into the free space.
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]';
  SOURCE_COUNT = 8; EDIT.deepSource = true;
  try {
    const probe = await openPage(browser, { width: 2000, height: 1000 }, HARNESS, { boards: true });
    await pickView(probe.page, 'Pipeline');
    await probe.page.waitForSelector('.crm-board');
    await settle(probe.page);
    await probe.page.locator('.crm-head [data-layout="overview"]').click();
    await probe.page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    const where = await probe.page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg) => ({
      template: seg.dataset.ovSeg.split('|').slice(1).join('|'),
      first: seg.querySelector('.crm-ov-bcol:not(.is-sources) [data-ov-board^="st:"]').dataset.ovBoard,
      second: seg.querySelectorAll('.crm-ov-bcol:not(.is-sources)')[1].querySelector('[data-ov-board^="st:"]').dataset.ovBoard
    }));
    await probe.page.close();
    const group = `sg:stage|${where.second.slice(3)}`;
    const def = { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'overview', columns: [], search: '', description: '',
      overview: { widgets: [{ id: 'w1', kind: 'pipeline', style: 'board', span: 12, options: { layout: { [where.template]: { [where.first]: { c: 1, o: 0 }, [group]: { c: 1, o: 1 } } } } }] } };
    const made = await app.inject({ method: 'POST', url: `/v1/crm/organizations/${orgId}/views`, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-csrf-token': session.csrf }, payload: { collection: 'opportunities', name: 'BBB placed sources', visibility: 'private', definition: def } });
    assert.equal(made.statusCode, 201, made.body);
    for (const height of [600, 1000]) {
      const { page, errors } = await openPage(browser, { width: 2000, height }, HARNESS, { boards: true });
      // The tall Appointment board of Jack's map.
      await page.addStyleTag({ content: `${TILE} [data-ov-board="${where.second}"]{min-height:250px}` });
      // From another view of the same pipeline, drawn already: only the placements differ, and they are drawn.
      await page.waitForSelector(`${TILE} .crm-ov-src`, { timeout: 20000 }); await page.waitForTimeout(800);
      await pickView(page, 'BBB placed sources');
      await page.waitForFunction((first) => [...document.querySelector(`.fmd-tile[data-kind="pipeline"] [data-ov-board="${first}"]`)?.parentElement.children || []].some((el) => el.classList.contains('crm-ov-src')), where.first, { timeout: 20000 });
      await page.waitForSelector(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-src`, { timeout: 20000 });
      await page.waitForTimeout(1200);
      const got = await page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg, w) => {
        const srcs = [...seg.querySelectorAll('.crm-ov-src')], firstCol = seg.querySelector(`[data-ov-board="${w.first}"]`).parentElement;
        const r = (el) => el.getBoundingClientRect(), band = Math.max(...[...seg.querySelectorAll('.crm-ov-bcol:not(.is-sources) > :not(.crm-ov-src)')].map((el) => r(el).bottom));
        return {
          folded: srcs.filter((el) => el.matches('.is-more, .is-group')).map((el) => el.innerText.replace(/\s+/g, ' ').trim()),
          home: seg.querySelectorAll('.crm-ov-bcol.is-sources > .crm-ov-src').length,
          placed: [...firstCol.children].filter((el) => el.classList.contains('crm-ov-src')).length,
          spill: Math.max(0, ...srcs.map((el) => Math.round(r(el).bottom - band)))
        };
      }, where);
      if (height === 1000) await shotTile(page, 'boards-sources-placed');
      assert.deepEqual(got, { folded: [], home: 6, placed: 2, spill: 0 }, `at ${height}: six in the column, two under First call, none folded, all inside the band: ${JSON.stringify(got)}`);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { EDIT.deepSource = false; await browser.close(); }
});

// `line`: the page height near which the full list stops fitting (swept closely around, down and back up). Alone the
// pipeline is never given less than its boards want, so it takes more sources to pass the line there.
for (const { view, count, line, others } of [
  { view: 'GP-741 dashboard', count: 8, line: 794, others: [{ id: 'w2', kind: 'schedule', span: 12 }, { id: 'w3', kind: 'summary', span: 12 }] },
  { view: 'GP-741 alone', count: 12, line: 632, others: [] }
]) test(`the pipeline boards: sources fold exactly when the full list does not fit (${view})`, async () => {
  // Jack, 2026-12-23: eight sources stayed unfolded in a band six rows high and spilled out of the top of the widget,
  // the first one cut off with nothing to scroll. His dashboard: two stages stacked in the first column, two sources
  // straight to the second one, other widgets under the pipeline.
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const TILE = '.fmd-tile[data-kind="pipeline"]', ROW = 36, WIDTH = 1520;
  SOURCE_COUNT = count; EDIT.deepSource = true;
  // The band is where the boards beside the sources are laid out; a row is 28 px and an 8 px gap.
  const read = (page) => page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg) => {
    const r = (el) => el.getBoundingClientRect(), col = seg.querySelector(':scope > .is-sources'), srcs = [...col.querySelectorAll('.crm-ov-src')], clip = r(seg.closest('.crm-ov-scroll'));
    const boards = [...seg.querySelectorAll(':scope > .crm-ov-bcol:not(.is-sources) > .crm-ov-bd')].map(r), top = Math.min(...boards.map((b) => b.top)), bottom = Math.max(...boards.map((b) => b.bottom));
    return { band: Math.floor(bottom - top), rows: srcs.length, folded: srcs.filter((el) => el.matches('.is-more, .is-group')).length, sum: srcs.reduce((n, el) => n + Number(el.dataset.ovCount || 0), 0),
      above: Math.round(Math.max(0, Math.max(top, clip.top) - r(srcs[0]).top)), below: Math.round(Math.max(0, r(srcs.at(-1)).bottom - Math.min(bottom, clip.bottom))) };
  });
  const check = (got, at) => {
    const seen = `${at}: ${JSON.stringify(got)}`, need = SOURCE_COUNT * ROW - 8;
    assert.deepEqual([got.above <= 1, got.below <= 1, got.sum], [true, true, sourceTotal], `every source row inside the band, every lead counted, ${seen}`);
    // Within a pixel of the line either answer is right (layout rounds half pixels).
    if (Math.abs(got.band - need) > 1) assert.equal(got.folded > 0, got.band < need, `folds exactly when the full list does not fit, ${seen}`);
  };
  try {
    const probe = await openPage(browser, { width: WIDTH, height: 1000 }, HARNESS, { boards: true });
    await pickView(probe.page, 'Pipeline');
    await probe.page.waitForSelector('.crm-board');
    await settle(probe.page);
    await probe.page.locator('.crm-head [data-layout="overview"]').click();
    await probe.page.waitForSelector(`${TILE} .crm-ov-bd`, { timeout: 20000 });
    const where = await probe.page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`).evaluate((seg) => ({
      template: seg.dataset.ovSeg.split('|').slice(1).join('|'),
      stages: [...seg.querySelectorAll('.crm-ov-bcol:not(.is-sources) [data-ov-board^="st:"]')].slice(0, 2).map((el) => el.dataset.ovBoard)
    }));
    await probe.page.close();
    const layout = { [where.template]: { [where.stages[0]]: { c: 1, o: 0 }, [where.stages[1]]: { c: 1, o: 1 } } };
    const save = async (name, widgets) => {
      const def = { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'overview', columns: [], search: '', description: '', overview: { widgets } };
      const made = await app.inject({ method: 'POST', url: `/v1/crm/organizations/${orgId}/views`, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-csrf-token': session.csrf }, payload: { collection: 'opportunities', name, visibility: 'private', definition: def } });
      assert.equal(made.statusCode, 201, made.body);
    };
    const pipeline = { id: 'w1', kind: 'pipeline', style: 'board', span: 12, options: { layout } };
    await save(view, [pipeline, ...others]);
    const { page, errors } = await openPage(browser, { width: WIDTH, height: 1000 }, HARNESS, { boards: true });
    await pickView(page, view);
    await page.waitForSelector(`${TILE} .crm-ov-bseg[data-ov-level="0"] .crm-ov-src`, { timeout: 20000 });
    await page.waitForTimeout(1200);
    const bands = [];
    const at = async (height) => { await page.setViewportSize({ width: WIDTH, height }); await page.waitForTimeout(300); const got = await read(page); bands.push(got); check(got, `${view} at ${height}`); };
    // Down through the threshold and back up.
    const heights = [1000, line + 60, ...Array.from({ length: 9 }, (_, i) => line + 12 - i * 3), line - 40, line - 80, 420];
    for (const height of [...heights, ...heights.slice(0, -1).reverse()]) await at(height);
    assert.ok(bands.some((b) => b.folded) && bands.some((b) => !b.folded), `${view}: both sides of the line seen ${JSON.stringify(bands.map((b) => [b.band, b.rows]))}`);
    // The widget restored from minimized: the dashboard eases it open with a scale, which must not be read as room.
    const height = line - 40;
    await page.setViewportSize({ width: WIDTH, height }); await page.waitForTimeout(350);
    if (others.length) for (let i = 0; i < 2; i++) {
      await page.locator(`${TILE} [data-fmd-menu]`).click();
      await page.locator('.fmd-menu [data-fmd-minimize="1"]').click();
      await page.waitForTimeout(500);
      await page.locator(`${TILE} [data-fmd-restore]`).click();
      await page.mouse.move(2, 2);
      await page.waitForTimeout(700);
      const got = await read(page);
      check(got, `${view} restored at ${height}`);
    }
    // A redraw while the tile is drawn scaled (the dashboard eases one that changes size), and one while a board is
    // taller for a moment: the same size gives the same rows afterwards.
    const seg = page.locator(`${TILE} .crm-ov-bseg[data-ov-level="0"]`);
    // Edit mode on and off again: the boards are drawn again at the same size.
    const redraw = async () => { for (let i = 0; i < 2; i++) { await page.locator(`${TILE} [data-ov-style]`).evaluate((el) => el.dispatchEvent(new CustomEvent('ov:edit-toggle'))); await page.waitForTimeout(450); } };
    const before = await read(page);
    for (const [name, on, off] of [
      ['scaled', (el) => { el.closest('.fmd-tile').style.transform = 'scale(1,1.6)'; }, (el) => { el.closest('.fmd-tile').style.transform = ''; }],
      ['taller', () => { const st = document.createElement('style'); st.id = 'gp741'; st.textContent = '.crm-ov-bseg[data-ov-level="0"] .crm-ov-bd[data-ov-board^="st:"]{min-height:460px}'; document.head.append(st); }, () => document.getElementById('gp741').remove()]
    ]) {
      await seg.evaluate(on); await redraw();
      if (name === 'taller') { const tall = await read(page); assert.deepEqual([tall.above, tall.folded], [0, 0], `a taller board gives the sources its room, from the top down: ${JSON.stringify(tall)}`); }
      await seg.evaluate(off); await redraw();
      const got = await read(page);
      check(got, `${view} after ${name}`);
      assert.equal(got.rows, before.rows, `the same rows after ${name}`);
    }
    await shotTile(page, `boards-sources-exact-${view.split(' ')[1]}`);
    assert.deepEqual(errors, []);
    await page.close();
  } finally { EDIT.deepSource = false; SOURCE_COUNT = 8; await browser.close(); }
});

test('the overview fills the height, and widgets minimize and restore', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    await page.waitForTimeout(400);
    const by = (s, kind) => s.tiles.find((t) => t.kind === kind);
    const check = async (label) => {
      const s = await fillState(page);
      if (process.env.CRM_OV_MEASURE) console.log('FILL', label, JSON.stringify(s));
      return s;
    };
    let s = await check('1440');
    assert.equal(s.fill, true, 'fills at 1440x900');
    assert.ok(s.scroll <= 1 && s.page <= 1, `no page scroll: ${JSON.stringify(s)}`);
    assert.ok(s.band <= 12, `no empty band at the bottom: ${s.band}`);
    assert.ok(by(s, 'schedule').h <= 230, `the schedule stays compact: ${by(s, 'schedule').h}`);
    // The pipeline grows only as far as its levels can use (nothing scrolls inside it); the halves get the rest.
    const pipeInner = await page.evaluate(() => { const sc = document.querySelector('.fmd-tile[data-kind="pipeline"] .crm-ov-scroll'); return sc.scrollHeight - sc.clientHeight; });
    assert.ok(pipeInner <= 1, `the pipeline shows all of its levels: ${pipeInner}`);
    assert.ok(by(s, 'summary').h > 200, `the halves get what the pipeline cannot use: ${by(s, 'summary').h}`);
    assert.deepEqual([s.summary.inner <= 1, s.summary.hidden], [true, 0], `every summary number shows, no scrolling inside: ${JSON.stringify(s.summary)}`);
    assert.ok(s.listRows >= 4, `the list gets the room the pipeline cannot use: ${s.listRows} rows`);
    await shot(page, 'fill-1440');
    const pipeBefore = by(s, 'pipeline').h;

    // Minimize the summary and the list from their menus: header bars with a key number; the pipeline takes the height.
    for (const kind of ['summary', 'list']) {
      await page.locator(`.fmd-tile[data-kind="${kind}"] [data-fmd-menu]`).click();
      await page.locator('.fmd-menu [data-fmd-minimize="1"]').click();
      await page.waitForSelector(`.fmd-tile[data-kind="${kind}"].is-min`);
    }
    await page.waitForTimeout(400);
    s = await check('1440-min');
    assert.equal(await page.locator('.crm-savebar').isVisible(), true, 'minimizing is an unsaved view change');
    assert.ok(by(s, 'summary').h <= 50 && by(s, 'list').h <= 50, `header bars only: ${JSON.stringify(s.tiles)}`);
    assert.match(by(s, 'summary').key, /in this view/);
    assert.match(by(s, 'list').key, /rows/);
    assert.ok(by(s, 'pipeline').h > pipeBefore + 100, `the pipeline takes the freed height: ${pipeBefore} → ${by(s, 'pipeline').h}`);
    assert.ok(s.scroll <= 1 && s.band <= 12, `still fills: ${JSON.stringify(s)}`);
    await shot(page, 'fill-1440-min');
    // The menu offers Restore; the chevron restores too.
    await page.locator('.fmd-tile[data-kind="summary"] [data-fmd-menu]').click();
    assert.equal(await page.locator('.fmd-menu [data-fmd-minimize="0"]').count(), 1, 'Restore in the menu');
    await page.keyboard.press('Escape');
    await page.locator('.fmd-tile[data-kind="summary"] [data-fmd-restore]').click();
    await page.waitForFunction(() => !document.querySelector('.fmd-tile[data-kind="summary"]').classList.contains('is-min'));

    // 1280x720 and a docked width, with the list still minimized.
    for (const [w, h] of [[1280, 720], [1000, 900], [1280, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(500);
      s = await check(`${w}x${h}`);
      if (s.fill) assert.ok(s.scroll <= 1 && s.band <= 12, `${w}x${h} fills: ${JSON.stringify(s)}`);
      if (s.fill && s.summary) assert.deepEqual([s.summary.inner <= 1, s.summary.hidden], [true, 0], `${w}x${h}: every summary number shows: ${JSON.stringify(s.summary)}`);
      await shot(page, `fill-${w}x${h}`);
    }
    await page.locator('.fmd-tile[data-kind="list"] [data-fmd-restore]').click();
    await page.waitForFunction(() => !document.querySelector('.fmd-tile.is-min'));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(500);
    s = await check('1280x720-open');
    if (s.fill) assert.ok(s.scroll <= 1 && s.band <= 12, `1280x720 fills: ${JSON.stringify(s)}`);
    await shot(page, 'fill-1280x720-open');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

/** Every tile's height on every frame for ms: how many times each one changed. */
const watchLayout = (page, ms) => page.evaluate((ms) => new Promise((resolve) => {
  const seen = new Map(), changes = {}, end = performance.now() + ms;
  const tick = () => {
    for (const t of document.querySelectorAll('.fmd-tile')) {
      const k = t.dataset.kind, h = Math.round(t.getBoundingClientRect().height);
      if (seen.has(k) && seen.get(k) !== h) (changes[k] ||= []).push(`${seen.get(k)}→${h}`);
      seen.set(k, h);
    }
    if (performance.now() < end) requestAnimationFrame(tick); else resolve(changes);
  };
  tick();
}), ms);

test('the overview settles: no tile changes height more than once after load or a resize', async () => {
  bigCounts = true;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] }); // real scrollbars: their size is what loops
  try {
    const { page, errors } = await openPage(browser, { width: 1264, height: 900 });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    for (const style of ['flowchart', 'board']) {
      await page.locator('.fmd-tile[data-kind="pipeline"] [data-fmd-menu]').click();
      await page.locator(`.fmd-menu [data-fmd-style="${style}"]`).click();
      await page.waitForSelector(`.fmd-tile[data-kind="pipeline"][data-style="${style}"]`);
      await page.setViewportSize({ width: 1264, height: 900 });
      const sizes = process.env.CRM_OV_PROBE ? [700, 740, 780, 820, 860].flatMap((h) => [1180, 1220, 1264, 1320].map((w) => [`${w}x${h}`, { width: w, height: h }])) : [['load', null], ['resize', { width: 1300, height: 880 }], ['1180x820 (flickered)', { width: 1180, height: 820 }], ['1180x860 (flickered)', { width: 1180, height: 860 }], ['resize back', { width: 1264, height: 900 }], ['pointer resting on a stage (its card open)', 'hover']];
      for (const [label, size] of sizes) {
        if (size === 'hover') await page.locator('.fmd-tile[data-kind="pipeline"] :is(.crm-ov-stage, .crm-ov-node:not(.is-exit))').nth(1).hover();
        else if (size) await page.setViewportSize(size);
        await page.waitForTimeout(300);
        const changes = await watchLayout(page, 2000);
        if (process.env.CRM_OV_MEASURE) console.log('SETTLE', style, label, JSON.stringify(changes));
        if (!process.env.CRM_OV_PROBE) assert.ok(Object.values(changes).every((list) => list.length <= 1), `${style} after ${label}: a tile changed height more than once: ${JSON.stringify(changes)}`);
      }
      assert.equal(await page.evaluate(() => document.querySelector('.crm-ov').dataset.fmdHeld || ''), '', `${style}: the layout settled on its own (the guard against two passes undoing each other never tripped)`);
      const state = await page.locator('.fmd-tile[data-kind="pipeline"]').evaluate((tile) => { const sc = tile.querySelector('.crm-ov-scroll'); return { inner: sc.scrollHeight - sc.clientHeight, sideways: sc.scrollWidth - sc.clientWidth, h: Math.round(tile.getBoundingClientRect().height) }; });
      if (process.env.CRM_OV_MEASURE) console.log('SETTLED', style, JSON.stringify(state));
      assert.deepEqual([state.inner <= 1, state.sideways <= 1], [true, true], `${style}: the pipeline gets the height its stages need, no scrollbars: ${JSON.stringify(state)}`);
      await shot(page, `settle-${style}`);
    }
    // Idle costs nothing (Jack: the CRM open slowed his computer): with the pointer away and nothing changing, 3 s change
    // nothing on the page, run no long task and ask for no frames or timers.
    await page.mouse.move(5, 5);
    await page.waitForTimeout(600);
    const idle = await page.evaluate(async () => {
      let mutations = 0, longtasks = 0, frames = 0, timers = 0;
      const mo = new MutationObserver((records) => { mutations += records.length; });
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      let po = null; try { po = new PerformanceObserver((list) => { longtasks += list.getEntries().length; }); po.observe({ type: 'longtask' }); } catch (_) {}
      const raf = window.requestAnimationFrame, st = window.setTimeout;
      window.requestAnimationFrame = (cb) => { frames++; return raf.call(window, cb); };
      window.setTimeout = (cb, ms, ...rest) => { timers++; return st.call(window, cb, ms, ...rest); };
      await new Promise((resolve) => st.call(window, resolve, 3000));
      window.requestAnimationFrame = raf; window.setTimeout = st; mo.disconnect(); po?.disconnect();
      return { mutations, longtasks, frames, timers, animations: document.getAnimations().filter((a) => a.playState === 'running').length };
    });
    assert.deepEqual(idle, { mutations: 0, longtasks: 0, frames: 0, timers: 0, animations: 0 }, `3 s idle on the overview: ${JSON.stringify(idle)}`);
    assert.deepEqual(errors, []);
  } finally { bigCounts = false; await browser.close(); }
});

test('Edit view › Edit layout: insert from the library, resize with the neighbour, and the summary\'s settings', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    await page.locator('.crm-head [data-layout="overview"]').click();
    await page.waitForSelector('.fmd-tile[data-kind="pipeline"] .crm-ov-stage', { timeout: 20000 });
    await settle(page);
    // Edit view holds the overview's widgets too: Edit layout closes it and starts arranging.
    await page.locator('.crm-head [data-edit-view]').click();
    await page.waitForSelector('.crm-ev.in [data-ev="widget-edit"]');
    await shot(page, 'ov-10-edit-view');
    await page.locator('.crm-ev [data-ev="widget-edit"]').click();
    await page.waitForSelector('.crm-ov.is-editing .fmd-gap');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => { const c = document.querySelector('.crm-content'); return c.scrollHeight - c.clientHeight; }), 0, 'edit mode still fits the height');
    await shot(page, 'ov-11-edit');
    // The gap beside the summary shows its line and "+".
    const span = (kind) => page.locator(`.fmd-tile[data-kind="${kind}"]`).getAttribute('data-span');
    const sumBox = await page.locator('.fmd-tile[data-kind="summary"]').boundingBox();
    await page.mouse.move(sumBox.x + sumBox.width + 6, sumBox.y + sumBox.height / 2);
    await page.waitForTimeout(200);
    await shot(page, 'ov-12-gap');
    // Resize: the summary's right edge two columns left snaps to 4; the list takes the room.
    const edge = await page.locator('.fmd-tile[data-kind="summary"] [data-fmd-resize]').boundingBox();
    const col = await page.$eval('.fmd-grid', (g) => (g.clientWidth - 11 * 12) / 12 + 12);
    await page.mouse.move(edge.x + 4, edge.y + edge.height / 2); await page.mouse.down();
    await page.mouse.move(edge.x + 4 - col * 1.7, edge.y + edge.height / 2, { steps: 6 });
    assert.equal(await page.locator('.fmd-tile[data-kind="summary"] .fmd-size').textContent(), '4 / 12');
    await shot(page, 'ov-13-resize');
    await page.mouse.up();
    await page.waitForTimeout(260);
    assert.deepEqual([await span('summary'), await span('list')], ['4', '8']);
    assert.equal(await page.locator('.crm-savebar').isVisible(), true, 'an unsaved view change');
    // The library: add an automations widget at the end.
    await page.locator('.crm-ov [data-fmd-add]').click();
    await page.waitForSelector('.fmd-lib .fmd-card[data-fmd-kind="automations"]');
    await page.locator('.fmd-lib .fmd-card[data-fmd-kind="automations"]').click();
    await page.waitForTimeout(250);
    await shot(page, 'ov-14-library');
    await page.locator('.fmd-lib [data-fmd-lib-add]').click();
    await page.waitForSelector('.fmd-tile[data-kind="automations"]');
    await page.locator('.crm-ov [data-fmd-done]').click();
    assert.equal(await page.locator('.crm-ov.is-editing').count(), 0);
    // The summary's settings: which numbers, in which order.
    const before = await page.locator('.fmd-tile[data-kind="summary"] .crm-ov-stat').count();
    await page.locator('.fmd-tile[data-kind="summary"] [data-fmd-menu]').click();
    await page.locator('.fmd-menu [data-fmd-settings]').click();
    await page.waitForSelector('.fmd-settings .fmd-choice[data-value="new"]');
    await page.locator('.fmd-settings .fmd-choice[data-value="new"] input').click();
    await page.waitForFunction(() => document.querySelector('.fmd-settings .fmd-choice[data-value="value"] [data-fmd-up]') && !document.querySelector('.fmd-settings .fmd-choice[data-value="value"] [data-fmd-up]').disabled);
    await page.locator('.fmd-settings .fmd-choice[data-value="value"] [data-fmd-up]').click();
    await page.waitForTimeout(150);
    await shot(page, 'ov-15-summary-settings');
    const labels = await page.locator('.fmd-tile[data-kind="summary"] .crm-ov-stat small').allTextContents();
    assert.equal(labels.length, before - 1, 'one number fewer');
    assert.equal(labels[0], 'Value', 'Value first');
    assert.equal(labels.includes('New in 30 days'), false);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});
