import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { placeTestViews } from './helpers/crm-test-views.mjs';

// The CRM's automation screens in a browser, against the server: the Automation section of the lead drawer (a
// cadence part-way), CRM settings › Automations (the Automations app on the CRM's groups, docs/architecture/
// automations-app.md; its own test is tests/automations-app-browser.test.mjs) and the CRM automation library it opens
// (new leads, all stages, a stage; a cadence made and changed there; one automation opened alone in its editor).
// Set CRM_SCREENSHOTS to keep a screenshot of each.
// node --experimental-sqlite --import tsx --test tests/crm-automations-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://crm.test';
const SHOTS = process.env.CRM_SCREENSHOTS || '';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
let app, storageRoot, orgId, session;

const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : [setCookie]).find((value) => String(value || '').startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-crm-automations-browser-'));
  Object.assign(process.env, {
    NODE_ENV: 'test', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0',
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, 'platform'), CRM_STORAGE_ROOT: path.join(storageRoot, 'crm'),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, 'firstmeasure', 'projects_index.sqlite'),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, 'pricebook'), EMAIL_OUTBOUND_DISABLED: '1', V1_LOG_LEVEL: 'error', CORS_ALLOWED_ORIGINS: ORIGIN
  });
  const { buildApp } = await import('../src/app.js');
  app = await buildApp(); await app.ready();
  const { nextTestPhone, enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await app.inject({ method: 'POST', url: '/v1/platform/auth/register', payload: { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_crm_auto_ui_${suffix}` } });
  assert.ok(registered.statusCode < 400, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId);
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
const templateUrl = () => `/v1/scopes/organizations/${orgId}/branches/default/templates/quote_pipeline`;
const email = (id, subject) => ({ id, automation: 'communications.sendEmail.v1', input: { to: 'ada@example.test', subject, text: `${subject}, from Summit Roofing` } });

/** A pipeline with a cadence on its first stage (the shape CRM settings › Automations writes), and one lead part-way through it. */
async function seed() {
  await placeTestViews(orgId, ['new_leads']);
  await inject('PUT', templateUrl(), {
    schema_version: 1, id: 'quote_pipeline', kind: 'pipeline', name: 'Quote pipeline', status: 'active', category_ids: ['sales'],
    work_plan: { title: 'Quote pipeline', root_nodes: [{
      id: 'phase', title: 'Sales', terminology_key: 'work.phase', completion_mode: 'all_children',
      children: [{
        id: 'quote_stage', title: 'Quote sent', terminology_key: 'work.stage', completion_mode: 'all_children',
        children: [
          { id: 'call', title: 'Call the customer', terminology_key: 'work.task', actionable: true },
          { id: 'auto_quote_stage_seeded', title: 'Quote follow-up', terminology_key: 'work.task', actionable: false, show_in_todo_list: false,
            metadata: { background: true, crm_automation: { id: 'seeded', all_stages: false } },
            external_triggers: [{ id: 'stop_on_reply', event: 'communication.received', transition: 'completed' }],
            sequence: { steps: [
              { id: 's1', actions: [email('a1', 'Thanks for your time')] },
              { id: 's2', wait: { minutes: 0.0001 }, actions: [email('a1', 'Any questions about the quote?')] },
              { id: 's3', wait: { days: 3 }, actions: [{ id: 'a1', automation: 'work.createTodo.v1', input: { title: 'Call about the quote' } }] }
            ] } }
        ]
      }, {
        id: 'won_stage', title: 'Won', terminology_key: 'work.stage', depends_on: ['quote_stage'],
        children: [{ id: 'celebrate', title: 'Celebrate', terminology_key: 'work.task', actionable: true }]
      }]
    }] }
  });
  const { receiveLead } = await import('../leads/receive.js');
  const { drainWorkEvents } = await import('../work/engine.js');
  const { runWorkSchedulerTick } = await import('../work/scheduler.js');
  await receiveLead(orgId, { project_id: 'lead_ada', title: 'Ada Cadence roof', source: { kind: 'web_form' }, address: '1 Elm St', contacts: [{ name: 'Ada Cadence', phone: '555-070-1000', email: 'ada@example.test' }] });
  await drainWorkEvents();
  await inject('POST', `/v1/scopes/organizations/${orgId}/projects/lead_ada/scopes`, { template_id: 'quote_pipeline' });
  await drainWorkEvents();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await runWorkSchedulerTick();
  await drainWorkEvents();
}

const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif}#main{height:100vh;display:flex;flex-direction:column}</style>
<script>window.__APP={orgId:'__ORG__'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};</script>
<script src="/libraries/platform-language/platform-language.js"></script>
<script src="/libraries/platform-terminology/platform-terminology.js"></script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/project-trays/project-trays.js"></script>
<script src="/libraries/app-runtime/app-chrome.js"></script>
<script src="/libraries/forms-api/forms-api.js"></script>
<script src="/libraries/apps/settings/forms.js"></script>
<script src="/libraries/apps/crm/app.js?v=test"></script>
</head><body><div id="main"></div><script>window.__mounted=window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'__ORG__'});</script></body></html>`;

async function openPage(browser, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS.replaceAll('__ORG__', orgId) });
    if (url.pathname.startsWith('/v1/')) {
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'crm.test' } });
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
  await page.waitForSelector('.crm-content table, .crm-content .crm-empty, .crm-content .crm-board', { timeout: 20000 });
  return { context, page, errors };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
const template = async () => (await inject('GET', templateUrl())).template;
const crmAutomations = (definition) => definition.work_plan.root_nodes[0].children.map((stage) => [stage.id, stage.children.filter((child) => child.metadata?.crm_automation).map((child) => child.title)]);

// Opens the lowest row whose head shows in the list, then measures where the opened item sits in the list's own scroller.
async function openLowRowAndMeasure(page, scope = ''){
  const ref = await page.evaluate((scope) => {
    const list = document.querySelector(`${scope} .fmau-list`), l = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll('.fmau-row')].filter((row) => { const b = row.getBoundingClientRect(); return b.height && b.top >= l.top && b.bottom <= l.bottom; });
    return rows.at(-1)?.dataset.ref;
  }, scope);
  await page.locator(`${scope} .fmau-row[data-ref="${ref}"]`).click();
  await page.waitForSelector(`${scope} [data-fmau-expanded="${ref}"] [data-fmau-words]`);
  await page.waitForTimeout(1200);
  return page.evaluate(({ scope, ref }) => {
    const list = document.querySelector(`${scope} .fmau-list`), l = list.getBoundingClientRect();
    const item = list.querySelector(`.fmau-item[data-item="${ref}"]`).getBoundingClientRect();
    const head = list.querySelector(`.fmau-row[data-ref="${ref}"]`).getBoundingClientRect();
    return { ref, scrollTop: list.scrollTop, listTop: l.top, listBottom: l.top + list.clientHeight, top: item.top, bottom: item.bottom, headTop: head.top, headBottom: head.bottom, windowScroll: scrollY };
  }, { scope, ref });
}
function assertRevealed(m, label){
  const room = m.listBottom - m.listTop, height = m.bottom - m.top;
  if (height <= room) {
    assert.ok(m.top >= m.listTop - 1 && m.bottom <= m.listBottom + 1, `${label}: ${m.ref} opened wholly in view (${Math.round(m.top)}..${Math.round(m.bottom)} in ${Math.round(m.listTop)}..${Math.round(m.listBottom)}, scrollTop ${m.scrollTop})`);
    const above = m.top - m.listTop, below = m.listBottom - m.bottom;
    assert.ok(Math.abs(above - below) < 40 || m.scrollTop === 0 || below < 12, `${label}: roughly centred (${Math.round(above)} above, ${Math.round(below)} below)`);
  } else {
    assert.ok(m.headTop >= m.listTop - 1 && m.headTop <= m.listTop + 24, `${label}: taller than the list, its head stays at the top (${Math.round(m.headTop)} vs ${Math.round(m.listTop)})`);
  }
  assert.equal(m.windowScroll, 0, `${label}: the list scrolls, not the window`);
}

test('CRM settings › Automations is the Automations app, and the CRM automation library manages a pipeline', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });

    // ---- CRM settings opens on Forms: the company's website forms, as Templates › Forms has them ----
    await page.locator('.crm-settings-btn').first().click();
    await page.waitForSelector('.fm-settings-modal [data-settings-modal-tab]', { timeout: 20000 });
    assert.deepEqual(await page.$$eval('.fm-settings-modal [data-settings-modal-tab]', (tabs) => tabs.map((tab) => tab.dataset.settingsModalTab)), ['forms', 'general', 'automations'], 'Forms is first');
    assert.equal(await page.locator('.fm-settings-modal [data-settings-modal-tab="forms"]').getAttribute('aria-selected'), 'true', 'and is where CRM settings opens');
    await page.waitForSelector('.fm-settings-modal .crm-forms-settings .fms-root', { timeout: 20000 });
    assert.equal(await page.locator('.fm-settings-modal-body[data-fms-space] .crm-forms-settings').count(), 1, 'the editor fills the window under its tabs, not the page under the window');
    await shot(page, 'crm-settings-forms');
    await page.locator('.fm-settings-modal [data-settings-modal-close]').click();
    await page.waitForSelector('.fm-settings-modal', { state: 'detached' });

    // ---- CRM settings › Automations, opened the way a stage's menu opens it: the Automations app ----
    await page.evaluate(() => window.FirstMateCrmAutomations.open({ template_id: 'quote_pipeline', stage_id: 'quote_stage' }));
    await page.waitForSelector('.fm-settings-modal .fmau [data-fmau-list]', { timeout: 20000 });
    assert.equal(await page.locator('.fm-settings-modal [data-settings-modal-tab="automations"]').getAttribute('aria-selected'), 'true', 'a stage menu lands on the Automations tab');
    assert.ok(await page.locator('.fm-settings-modal .crm-settings-window > .crm-fill').count() === 1, 'the app fills the settings panel');
    await shot(page, 'automations-app');

    // ---- Opening a low row in the CRM settings window at 1004×768 scrolls the app's list, not the window ----
    await page.setViewportSize({ width: 1004, height: 768 });
    await page.waitForTimeout(300);
    assertRevealed(await openLowRowAndMeasure(page, '.fm-settings-modal'), 'CRM settings 1004x768');
    await shot(page, 'automations-reveal-1004');
    await page.setViewportSize({ width: 1440, height: 900 });

    // ---- The CRM automation library: the editor the app opens, and its list ----
    await page.locator('.fm-settings-modal [data-settings-modal-close]').click();
    await page.evaluate((org) => {
      const host = document.createElement('div');
      host.className = 'crm'; host.style.cssText = 'display:block;height:auto;min-height:0;overflow:auto';
      document.querySelector('.crm-content').replaceChildren(host);
      document.querySelector('.crm-content').classList.remove('crm-fill');
      window.__amHost = host;
      window.FirstMateCrmAutomations.mount(host, { orgId: org, branchId: 'default', target: { template_id: 'quote_pipeline', stage_id: 'quote_stage' }, toast(message, ok){ (window.__toasts ||= []).push([message, ok]); } });
    }, orgId);
    await page.waitForSelector('.crm-am [data-am-stage="quote_stage"]', { timeout: 20000 });
    assert.equal(await page.locator('[data-am-pipeline]').inputValue(), 'quote_pipeline');
    assert.ok(await page.locator('[data-am-stage="quote_stage"]').evaluate((el) => el.classList.contains('focus')), 'the stage asked for is marked');
    await shot(page, 'automations-manage');

    // New leads: where they go, and what runs when one arrives (the platform's rules, in words).
    const newLeads = page.locator('[data-am-group="new_leads"]');
    assert.match(await newLeads.innerText(), /Where a new lead goes/i);
    assert.ok(await newLeads.locator('[data-am-rule]').count() >= 1, 'the lead.received rules are listed');
    assert.match(await newLeads.locator('[data-am-route="0"] .crm-am-row-words').innerText(), /^When the source type is missed call$/, 'a routing rule is said in words');
    await newLeads.locator('[data-am-default-dest]').selectOption('quote_pipeline');
    // The select holds its new value at once: wait for the save itself (its toast).
    const saves = (n) => page.waitForFunction((count) => (window.__toasts || []).filter(([, ok]) => ok).length >= count, n);
    await saves(1);
    assert.equal(await page.locator('[data-am-default-dest]').inputValue(), 'quote_pipeline');
    let routing = (await inject('GET', `/v1/scopes/organizations/${orgId}/branches/default/intake-routing`)).routing;
    assert.deepEqual([routing.default_entry, routing.default_template_id], ['scope', 'quote_pipeline'], 'the default is saved through intake routing');
    await page.locator('[data-am-default-dest]').selectOption('');
    await saves(2);
    routing = (await inject('GET', `/v1/scopes/organizations/${orgId}/branches/default/intake-routing`)).routing;
    assert.equal(routing.default_entry, 'unscoped');

    // The seeded cadence, in words.
    const seeded = page.locator('[data-am-stage="quote_stage"] [data-am-auto="seeded"]');
    const words = await seeded.locator('.crm-am-row-words').innerText();
    assert.match(words, /When a lead enters the stage: email the customer “Thanks for your time”/);
    assert.match(words, /then after 3 days: add the to-do “Call about the quote”/);
    assert.match(words, /Stops when the customer replies/);
    await page.waitForFunction(() => /2 emails in the last 30 days/.test(document.querySelector('[data-am-total="quote_stage"]')?.textContent || ''));

    // A new cadence on the Won stage: a text at once, an email two days later, stopped by a reply.
    await page.locator('[data-am-stage="won_stage"] [data-am-new]').click();
    await page.waitForSelector('[data-am-editor]');
    assert.equal(await page.locator('[data-am-scope]').inputValue(), 'won_stage');
    await page.locator('[data-am-title]').fill('Welcome aboard');
    await page.locator('[data-am-field="0.0.type"]').selectOption('text');
    await page.locator('[data-am-field="0.0.text"]').fill('Hi ');
    await page.locator('[data-am-step="0"] [data-am-chip]', { hasText: 'First name' }).click();
    assert.equal(await page.locator('[data-am-field="0.0.text"]').inputValue(), 'Hi {{contact.first_name}}', 'a placeholder chip inserts its template');
    assert.equal(await page.locator('.crm-am-editor').getByText('{{', { exact: false }).count(), 0, 'no template syntax is shown as a hint');
    await page.locator('[data-am-field="0.0.text"]').fill('Thanks for choosing us!');
    await page.locator('[data-am-add-step]').click();
    await page.locator('[data-am-step="1"] [data-am-wait]').fill('2');
    await page.locator('[data-am-field="1.0.type"]').selectOption('email');
    await page.locator('[data-am-field="1.0.subject"]').fill('What happens next');
    await page.locator('[data-am-field="1.0.text"]').fill('Here is the plan.');
    await page.locator('[data-am-reply]').check();
    assert.match(await page.locator('.crm-am-foot').innerText(), /applies to leads that enter the stage from now on/, 'the save says who it reaches');
    assert.equal(await page.locator('[data-am-push]').isChecked(), false, 'reaching leads already there is a choice, off until taken');
    await shot(page, 'automations-editor');
    await page.locator('[data-am-save]').click();
    await page.waitForSelector('[data-am-stage="won_stage"] [data-am-auto]');
    let saved = await template();
    assert.deepEqual(crmAutomations(saved.definition), [['quote_stage', ['Quote follow-up']], ['won_stage', ['Welcome aboard']]]);
    const made = saved.definition.work_plan.root_nodes[0].children[1].children.find((child) => child.title === 'Welcome aboard');
    assert.equal(made.metadata.background, true);
    assert.deepEqual(made.sequence.steps.map((step) => [step.wait || null, step.actions[0].automation, step.actions[0].input.text]), [[null, 'communications.sendSms.v1', 'Thanks for choosing us!'], [{ days: 2 }, 'communications.sendEmail.v1', 'Here is the plan.']]);
    assert.equal(made.external_triggers[0].event, 'communication.received');
    assert.match(await page.locator('[data-am-stage="won_stage"] .crm-am-row-words').innerText(), /text the customer “Thanks for choosing us!”[\s\S]*then after 2 days: email the customer “What happens next”/);

    // Change it: the timing, and for all stages.
    await page.locator('[data-am-stage="won_stage"] [data-am-edit]').click();
    await page.waitForSelector('[data-am-editor]');
    assert.equal(await page.locator('[data-am-field="1.0.subject"]').inputValue(), 'What happens next', 'the editor opens with what was saved');
    await page.locator('[data-am-step="1"] [data-am-wait]').fill('5');
    await page.locator('[data-am-scope]').selectOption('*');
    await page.locator('[data-am-save]').click();
    await page.waitForSelector('[data-am-group="all"] [data-am-auto]');
    saved = await template();
    assert.deepEqual(crmAutomations(saved.definition), [['quote_stage', ['Quote follow-up', 'Welcome aboard']], ['won_stage', ['Welcome aboard']]], 'all stages puts it on every stage');
    assert.deepEqual(saved.definition.work_plan.root_nodes[0].children[1].children.find((child) => child.title === 'Welcome aboard').sequence.steps[1].wait, { days: 5 });

    // Off, then deleted: every copy goes.
    await page.locator('[data-am-group="all"] [data-am-toggle]').uncheck({ force: true });
    await page.waitForFunction(() => document.querySelector('[data-am-group="all"] .crm-am-row.off'));
    assert.equal((await template()).definition.work_plan.root_nodes[0].children[0].children.find((child) => child.title === 'Welcome aboard').sequence.enabled, false);
    await page.locator('[data-am-group="all"] [data-am-delete]').click();
    await page.waitForFunction(() => !document.querySelector('[data-am-group="all"] [data-am-auto]'));
    assert.deepEqual(crmAutomations((await template()).definition), [['quote_stage', ['Quote follow-up']], ['won_stage', []]]);

    // A new-lead automation is an organization rule on lead.received.
    await page.locator('[data-am-group="new_leads"] [data-am-new]').click();
    await page.waitForSelector('[data-am-editor]');
    assert.equal(await page.locator('[data-am-add-step]').count(), 0, 'no waits before a pipeline');
    await page.locator('[data-am-title]').fill('Greet new leads');
    await page.locator('[data-am-field="0.0.type"]').selectOption('todo');
    await page.locator('[data-am-field="0.0.title"]').fill('Say hello');
    await page.locator('[data-am-save]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-am-group="new_leads"] .crm-am-row-title')].some((el) => el.textContent === 'Greet new leads'));
    const rules = (await inject('GET', `/v1/work/organizations/${orgId}/branches/default/automation-rules`)).rules;
    const own = rules.find((rule) => rule.id.startsWith('crm_new_lead_'));
    assert.deepEqual([own.event, own.title, own.actions[0].automation, own.actions[0].input.title], ['lead.received', 'Greet new leads', 'work.createTodo.v1', 'Say hello']);

    // Editor only (how the Automations app opens one): the automation asked for, and onClose instead of the list.
    const closed = await page.evaluate((org) => new Promise((resolve) => {
      const host = document.createElement('div');
      host.className = 'crm';
      document.querySelector('.crm-content').replaceChildren(host);
      window.FirstMateCrmAutomations.mount(host, { orgId: org, branchId: 'default', target: { template_id: 'quote_pipeline' }, toast(){}, editor: { automation_id: 'seeded', stage_id: 'quote_stage' }, onClose: resolve });
      const wait = setInterval(() => {
        const title = host.querySelector('[data-am-title]');
        if (!title) return;
        clearInterval(wait);
        window.__editorTitle = title.value;
        host.querySelector('[data-am-cancel]').click();
      }, 50);
    }), orgId);
    assert.equal(await page.evaluate(() => window.__editorTitle), 'Quote follow-up', 'the editor opens on the automation asked for');
    assert.deepEqual(closed, { saved: false }, 'Cancel closes it without drawing the list');

    // The library's list in a narrow panel: the rows stack, by the section's own width.
    await page.evaluate((org) => {
      const host = document.createElement('div');
      host.className = 'crm'; host.style.cssText = 'display:block;height:auto;min-height:0;overflow:auto';
      document.querySelector('.crm-content').replaceChildren(host);
      window.FirstMateCrmAutomations.mount(host, { orgId: org, branchId: 'default', target: { template_id: 'quote_pipeline' }, toast(){} });
    }, orgId);
    await page.waitForSelector('.crm-am .crm-am-row');
    await page.setViewportSize({ width: 430, height: 900 });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.crm-am-row')).flexDirection === 'column');
    await shot(page, 'automations-manage-narrow');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});


test('the lead drawer shows a cadence part-way, and leads to its stage automations', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // A list of every lead: Pipeline itself is the pipeline alone (GP-735).
    const { view } = await inject('POST', `/v1/crm/organizations/${orgId}/views`, { name: 'Every lead', collection: 'opportunities', definition: { layout: 'list' } });
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    // ---- The lead drawer ----
    await page.evaluate(() => document.querySelector('.crm-view-pick')?.click());
    await page.waitForFunction(() => document.querySelector('.crm')?.classList.contains('rail-open'));
    // Ada has a sales scope, so she is not among new leads (the rail's first view).
    await page.locator(`.crm-rail [data-open-view="${view.id}"]`).click();
    await page.waitForSelector('.crm-content [data-row]', { timeout: 20000 });
    await page.locator('.crm-content [data-row]', { hasText: 'Ada Cadence' }).first().click();
    const section = page.locator('.crm-drawer [data-automation-slot]');
    await section.locator('[data-cadence]').waitFor({ timeout: 20000 });
    const card = section.locator('[data-cadence]');
    assert.equal(await card.getAttribute('data-state'), 'running');
    assert.equal(await card.locator('.crm-auto-title').innerText(), 'Quote follow-up');
    assert.match(await card.locator('[data-progress]').innerText(), /2 of 3 done/);
    assert.match(await card.locator('[data-summary]').innerText(), /^Next: to-do, /);
    assert.match(await section.locator('[data-counts]').innerText(), /^2 emails( · .+)? sent automatically$/);
    await card.locator('.crm-auto-steps summary').click();
    assert.deepEqual(await card.locator('[data-step]').evaluateAll((steps) => steps.map((step) => step.dataset.status)), ['done', 'done', 'scheduled']);
    assert.match(await card.locator('[data-step="s1"]').innerText(), /Email[\s\S]*Thanks for your time[\s\S]*Done /);
    assert.match(await card.locator('[data-step="s3"]').innerText(), /Call about the quote[\s\S]*Scheduled for /);
    // The cadence's two emails are listed (a platform new-lead rule may add its own call list entry beside them).
    assert.equal(await section.locator('.crm-auto-history li', { hasText: 'Quote follow-up' }).count(), 2, 'what went out is listed');
    await shot(page, 'automations-drawer');

    // The customer replies: the cadence says so.
    await inject('POST', `/v1/work/organizations/${orgId}/events/emit`, { event: 'communication.received', project_id: 'lead_ada', payload: { channel: 'sms' } });
    await page.locator('.crm-drawer [data-close-drawer]').first().click();
    await page.locator('.crm-content [data-row]', { hasText: 'Ada Cadence' }).first().click();
    await page.waitForFunction(() => document.querySelector('.crm-drawer [data-cadence]')?.dataset.state === 'stopped', null, { timeout: 20000 });
    assert.match(await page.locator('.crm-drawer [data-cadence] [data-summary]').innerText(), /Stopped: the customer replied/);
    assert.match(await page.locator('.crm-drawer [data-cadence] [data-step="s3"]').innerText(), /Not sent: the customer replied/);
    await shot(page, 'automations-drawer-replied');

    // From the lead to its stage's automations: the Automations app.
    await page.locator('.crm-drawer [data-auto-manage]').first().click();
    await page.waitForSelector('.fm-settings-modal .fmau', { timeout: 20000 });
    assert.equal(await page.locator('.fm-settings-modal [data-settings-modal-tab="automations"]').getAttribute('aria-selected'), 'true');

    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
