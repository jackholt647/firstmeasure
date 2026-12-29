import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

// Golden comparison for flows phase 0 (docs/architecture/flows-build-plan.md, "Ground rules"): the same flows played
// through the v1 player (kept as tests/fixtures/flow-player-v1.js) and the new player (block registry + the `modal`,
// `panel` and `call_script` styles) against the real server must show the same text, the same steps in order, send
// the same writes and draw the same pixels, on the call, panel and modal surfaces, at 1280×800 and 390×844.
// FLOW_SCREENSHOTS=<dir> keeps the screenshots.
// node --experimental-sqlite --import tsx --test tests/flow-player-golden-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://flows.test';
const SHOTS = process.env.FLOW_SCREENSHOTS || '';
let app = null, storageRoot = '', session = null, orgId = '', lead = null;
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-flow-golden-'));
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
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_flow_gold_${suffix}`
  } });
  assert.equal(registered.statusCode < 400, true, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId, {});
  const { newLeadFlow, manualLeadFlow, SUGGESTED_QUESTIONS } = await import('../flows/new-lead.js');
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'new_lead_call', definition: newLeadFlow({ contact: 'call', no_answer: ['text', 'retry'], questions: SUGGESTED_QUESTIONS.slice(0, 3) }) });
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'new_lead', definition: manualLeadFlow(SUGGESTED_QUESTIONS.slice(0, 2)) });
  // A lead to call: made by playing New › Lead once.
  let view = await inject('POST', `/v1/flows/organizations/${orgId}/runs`, { flow_id: 'new_lead', source: { kind: 'new_menu' } });
  view = await inject('POST', `/v1/flows/organizations/${orgId}/runs/${view.run.id}/steps/who`, { answers: { name: 'Ada Stone', phone: '555-010-2000', email: 'ada@example.com', address: '4 Oak Ln' } });
  lead = { project_id: view.project.id, contact_id: view.contact.id };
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

const harness = (player) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{--primary:#2563eb;--primary-rgb:37,99,235}html,body{margin:0;font-family:Arial,sans-serif;background:#fff}#host{box-sizing:border-box;padding:16px;width:min(460px,100vw)}</style>
<script>window.__APP={orgId:'${orgId}'};</script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="${player}"></script>
</head><body><div id="host"></div></body></html>`;

async function openPage(browser, viewport, player) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  const writes = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: harness(player === 'v1' ? '/v1-player.js' : '/libraries/flows/flow-player.js') });
    if (url.pathname === '/v1-player.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: await readFile(path.join(PUBLIC, 'v1/tests/fixtures/flow-player-v1.js')) });
    if (url.pathname.startsWith('/v1/')) {
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'flows.test' } });
      if (request.method() !== 'GET') writes.push([request.method(), normalize(url.pathname), normalize(request.postData() || '')]);
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
    }
    try { return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/harness.html`);
  await page.waitForFunction(() => window.FirstMateFlows);
  return { context, page, errors, writes };
}
const normalize = (value) => String(value).replace(/flowrun_[0-9a-f]+/g, 'RUN').replace(/"revision":\d+/g, '"revision":N').replace(/project_[A-Za-z0-9_-]+|proj[A-Za-z0-9_-]{6,}/g, 'PROJECT');

/** What a person sees: the text of the flow and the step it is on, without the run's ids. */
const state = (page) => page.evaluate(() => {
  const el = document.querySelector('.fmf');
  return el ? { step: el.dataset.step || (el.hasAttribute('data-done') ? 'done' : ''), text: el.innerText.replace(/\s+/g, ' ').trim(),
    pressed: [...el.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent.trim()), inputs: [...el.querySelectorAll('input,textarea')].map((i) => i.value) } : null;
});
async function settle(page, step) {
  await page.waitForFunction((want) => { const el = document.querySelector('.fmf'); return el && (want ? (el.dataset.step === want || (want === 'done' && el.hasAttribute('data-done'))) : true) && !el.querySelector('[data-next][disabled]'); }, step, { timeout: 15000 });
  await page.waitForTimeout(150);
}
async function capture(page, selector, name, shots) {
  const target = await page.$(selector);
  const png = await target.screenshot();
  shots.push({ name, png });
  if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await writeFile(path.join(SHOTS, `${name}.png`), png); }
  return png;
}
async function pixelsDiffer(a, b) {
  const [x, y] = await Promise.all([sharp(a).raw().toBuffer({ resolveWithObject: true }), sharp(b).raw().toBuffer({ resolveWithObject: true })]);
  if (x.info.width !== y.info.width || x.info.height !== y.info.height) return `size ${x.info.width}×${x.info.height} vs ${y.info.width}×${y.info.height}`;
  let differ = 0;
  // One step in 255 is how the rasterizer rounds a corner's edge from one run to the next, not something drawn differently.
  for (let i = 0; i < x.data.length; i++) if (Math.abs(x.data[i] - y.data[i]) > 1) differ++;
  return differ ? `${differ} channel values differ` : '';
}

/** One surface played the same way in a player: what was seen at each point, the writes, and screenshots. */
async function play(browser, viewport, player, surface) {
  const { context, page, errors, writes } = await openPage(browser, viewport, player);
  const seen = [], shots = [], tag = `${surface}-${viewport.width}-${player}`;
  try {
    if (surface === 'call') {
      const run = await inject('POST', `/v1/flows/organizations/${orgId}/runs`, { flow_id: 'new_lead_call', source: { kind: 'crm', ...lead } });
      await page.evaluate((id) => { window.__player = FirstMateFlows.mount(document.getElementById('host'), { runId: id, surface: 'call' }); }, run.run.id);
      await settle(page, 'dial'); seen.push(await state(page)); await capture(page, '#host', `${tag}-1-dial`, shots);
      await page.click('.fmf-option[data-value="no"]');
      await settle(page, 'no_answer'); seen.push(await state(page)); await capture(page, '#host', `${tag}-2-no-answer`, shots);
      await page.click('[data-back]');
      await settle(page, 'dial'); seen.push(await state(page)); await capture(page, '#host', `${tag}-3-back`, shots);
      await page.click('.fmf-option[data-value="yes"]');
      await settle(page, 'greet'); seen.push(await state(page)); await capture(page, '#host', `${tag}-4-greet`, shots);
    } else if (surface === 'panel') {
      await page.evaluate(() => { window.__player = FirstMateFlows.mount(document.getElementById('host'), { flowId: 'new_lead', surface: 'panel' }); });
      await settle(page, 'who'); seen.push(await state(page)); await capture(page, '#host', `${tag}-1-who`, shots);
      await page.click('[data-next]');
      await settle(page, 'who'); seen.push(await state(page)); await capture(page, '#host', `${tag}-2-required`, shots);
      await page.fill('[data-key="name"]', 'Grace Hopper'); await page.fill('[data-key="phone"]', '555-010-3000');
      await page.click('[data-next]');
      await settle(page, 'ask_need'); seen.push(await state(page)); await capture(page, '#host', `${tag}-3-need`, shots);
      await page.click('[data-back]');
      await settle(page, 'who'); seen.push(await state(page));
    } else {
      await page.evaluate(() => { FirstMateFlows.open('new_lead', { label: 'New Lead', source: { kind: 'new_menu' } }); });
      await settle(page, 'who'); seen.push(await state(page)); await capture(page, '.fm-flow-modal', `${tag}-1-modal`, shots);
      await page.fill('[data-key="name"]', 'Alan Turing'); await page.fill('[data-key="email"]', 'alan@example.com');
      await page.keyboard.press('Enter');
      await settle(page, 'ask_need'); seen.push(await state(page)); await capture(page, '.fm-flow-modal', `${tag}-2-modal-need`, shots);
      await page.click('.fm-flow-modal-close');
      await page.waitForFunction(() => !document.querySelector('.fm-flow-modal'));
    }
    assert.deepEqual(errors, [], `${tag}: no page errors`);
    return { seen, writes, shots };
  } finally { await context.close(); }
}

test('the call, panel and modal surfaces look and behave the same through the block registry and styles', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      for (const surface of ['call', 'panel', 'modal']) {
        const before = await play(browser, viewport, 'v1', surface);
        const now = await play(browser, viewport, 'v2', surface);
        const where = `${surface} at ${viewport.width}×${viewport.height}`;
        assert.deepEqual(now.seen.map((entry) => entry.step), before.seen.map((entry) => entry.step), `${where}: the same steps in order`);
        assert.deepEqual(now.seen, before.seen, `${where}: the same text, choices and inputs`);
        assert.deepEqual(now.writes, before.writes, `${where}: the same writes`);
        for (const [index, shot] of now.shots.entries()) {
          const difference = await pixelsDiffer(before.shots[index].png, shot.png);
          assert.equal(difference, '', `${where}: ${shot.name} draws the same pixels`);
        }
      }
    }
  } finally { await browser.close(); }
});

// Edit mode's registration contract (docs/architecture/edit-mode.md, "What a flow describes") and the presentation:
// a mounted flow registers itself, describes its style parameters, and redraws the same run at the same step with the
// same answers in a draft presentation; an organization override reaches every mounted flow; a style that does not
// offer the surface is passed over. The check and widget blocks draw what the server read.
test('a flow registers with edit mode and redraws in place in a draft presentation', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { context, page, errors, writes } = await openPage(browser, { width: 1280, height: 800 }, 'v2');
    await page.evaluate(() => {
      const handles = [];
      window.FirstMateEditables = { active: true, drafts: {}, listeners: [], handles,
        register(el, options) { const handle = { el, options, changed: 0 }; handles.push(handle); return { changed(){ handle.changed++; }, unregister(){ handle.gone = true; } }; },
        on(type, fn) { this.listeners.push(fn); }, draftFor(target) { return this.drafts[target] || null; } };
      window.__player = FirstMateFlows.mount(document.getElementById('host'), { flowId: 'new_lead', surface: 'panel' });
    });
    await settle(page, 'who');
    const registered = await page.evaluate(() => { const h = FirstMateEditables.handles[0]; return { kind: h.options.kind, target: h.options.target, marked: h.el.hasAttribute('data-fm-flow-surface'), editable: h.el.getAttribute('data-fm-editable') }; });
    assert.deepEqual(registered, { kind: 'flow', target: 'flow:new_lead', marked: true, editable: 'flow:new_lead' });
    const described = await page.evaluate(() => FirstMateEditables.handles[0].options.describe());
    assert.deepEqual([described.kind, described.flow_id, described.flow_kind, described.surface, described.presentation, described.editable], ['flow', 'new_lead', 'workflow', 'panel', { style: 'panel', header: 'title' }, { flow: true }]);
    assert.deepEqual(described.parameters.map((parameter) => [parameter.key, parameter.type]), [['style', 'choice'], ['header', 'choice']]);
    assert.deepEqual(described.parameters[0].options.map((option) => option.value), ['panel', 'stage'], 'only styles that offer the surface (the stage does, GP-746)');

    // A draft redraws in place: same step, what was typed is kept, nothing is written.
    await page.fill('[data-key="name"]', 'Typed but not sent');
    const before = writes.length;
    await page.evaluate(() => FirstMateEditables.handles[0].options.preview({ style: 'panel', header: 'none' }));
    await page.waitForFunction(() => !document.querySelector('.fmf-head'));
    assert.deepEqual(await page.evaluate(() => [document.querySelector('.fmf').dataset.step, document.querySelector('[data-key="name"]').value, document.querySelector('.fmf').dataset.header]), ['who', 'Typed but not sent', 'none']);
    assert.equal(writes.length, before, 'a draft writes nothing');
    await page.evaluate(() => FirstMateEditables.handles[0].options.preview(null));
    await page.waitForSelector('.fmf-head');
    // A call script's style on the panel surface is passed over for the panel's own.
    await page.evaluate(() => FirstMateEditables.handles[0].options.preview({ style: 'call_script' }));
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.querySelector('.fmf').dataset.style), 'panel');

    // An organization override (edit mode's published overlay) reaches the flow on its surface only.
    await page.evaluate(() => FirstMateFlows.setPresentationSource((target) => target === 'flow:new_lead' ? { surfaces: { panel: { params: { header: 'none' } } } } : null));
    await page.waitForFunction(() => !document.querySelector('.fmf-head'));
    await page.evaluate(() => FirstMateFlows.setPresentationSource(null));
    await page.waitForSelector('.fmf-head');

    // The check and widget renderers: a preview loads their families; each draws what the server read.
    await page.evaluate(() => {
      window.FirstMateWidgets = { mount(host, ref, ctx) { host.innerHTML = `<button data-widget-ref="${ref.id}:${ref.target.projectId}">Pick</button>`; host.querySelector('button').onclick = () => ctx.onSelect({ items: ['l1'] }); return { destroy(){} }; } };
      const el = document.createElement('div'); el.id = 'blocks'; document.body.appendChild(el);
      window.__preview = FirstMateFlows.preview(el, { name: 'Close out', kind: 'workflow', start: 'a', steps: [{ id: 'a', title: 'Checks', blocks: [
        { id: 'ck', kind: 'check', check: 'a' }, { id: 'w', kind: 'widget', widget: 'work.completion', key: 'done' }] }] });
    });
    await page.waitForSelector('#blocks .fmf[data-step="a"] .fmf-check');
    assert.match(await page.locator('#blocks .fmf-widget').innerText(), /shows here for the run's project/, 'a preview has no project to mount a widget on');
    const out = await page.evaluate(() => {
      const ctx = (block, extra = {}) => ({ block, value: undefined, answers: {}, preview: false, kind: 'workflow', surface: 'panel', context: { project: { id: 'project_9' } }, orgId: 'org_1', L: (k, f) => f, esc: (v) => String(v ?? ''), change(){}, advance(){}, mount(){}, ...extra });
      const check = document.createElement('div'), widget = document.createElement('div');
      document.body.append(check, widget);
      FirstMateFlows.blockRenderer('check').mount(check, ctx({ id: 'ck', kind: 'check', check: 'a', result: { status: 'warning', title: 'Materials', summary: '2 lines not delivered', rows: [{ label: 'Shingles', detail: '10 sq', status: 'warning' }], missing: ['delivery'] } }));
      const handle = FirstMateFlows.blockRenderer('widget').mount(widget, ctx({ id: 'w', kind: 'widget', key: 'done', widget_ref: { id: 'work.completion', version: '1', config: {} } }));
      widget.querySelector('button').click();
      return { status: check.querySelector('.fmf-check').dataset.status, text: check.innerText.replace(/\s+/g, ' ').trim(), ref: widget.querySelector('button').dataset.widgetRef, value: handle.value() };
    });
    assert.deepEqual(out, { status: 'warning', text: 'Materials 2 lines not delivered Shingles · 10 sq Missing: delivery', ref: 'work.completion:project_9', value: { items: ['l1'] } });
    assert.deepEqual(errors, []);
    await context.close();
  } finally { await browser.close(); }
});
