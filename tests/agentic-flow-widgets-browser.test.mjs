// GP-321 (GP-317; docs/architecture/flows.md, "Agentic flows (GP-317)", "Steps as widgets"): an agentic flow's own
// steps and setup steps drawn as widgets beside the agent (public/libraries/flows/agentic-widgets.js). The real flow
// player's block renderers draw a step against the conversation's run (stubbed /runs routes); the real company-type
// module draws the setup step and Done saves it through its published action (stubbed publication). The player
// (agentic.js, GP-318) is a stub that collects the registered sources. SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const file = (path) => readFile(new URL(`../public/${path}`, import.meta.url), 'utf8');
const copy = (text) => ({ key: 'gx_test_label', text });
const CATALOG = {
  company_types: [{ id: 'roofing_contractor', label: copy('Roofing contractor'), terms: ['roofer', 'roofing'], services: ['re_roof'] }, { id: 'general_contractor', label: copy('General contractor'), terms: ['gc'], services: [] }],
  services: [{ id: 're_roof', label: copy('Re-roofs') }],
  sales_teams: [['just_me', 'Just me', 'I meet the customers and sell the work myself.'], ['small_team', 'A small sales team', 'A few salespeople run the appointments.'],
    ['managed_team', 'A sales team with managers', 'Salespeople, and managers who oversee them.'], ['no_sales', 'We don’t do sales appointments', 'Work comes to us already sold, or by phone.']]
    .map(([id, label, hint]) => ({ id, label: copy(label), hint: copy(hint) }))
};
const COMPANY_TYPE = { id: 'company.type', version: 1, widget: 'company_type', title: { key: 'gx_step_company_type_title', text: 'What kind of company are you?' },
  ui: { widget: 'module', module: '/libraries/setup-steps/company-profile.js?v=test' }, options: { part: 'type' }, writes: { action: 'company-profile.save', target: 'organization' }, answered: false, ensured: true };
const ROOF = { id: 'roof', title: 'Roof type', blocks: [{ id: 'kind', kind: 'choice', key: 'roof_kind', label: 'What do you mostly put on?', options: [{ id: 'shingle', label: 'Shingles' }, { id: 'metal', label: 'Metal' }] }] };
const DETAILS = { id: 'details', title: 'Details', blocks: [{ id: 'kind', kind: 'choice', key: 'roof_kind', label: 'Roof', options: [{ id: 'shingle', label: 'Shingles' }, { id: 'metal', label: 'Metal' }] }, { id: 'n', kind: 'ask', key: 'notes', label: 'Anything else?' }] };
const PAGE = `<!doctype html><html><head><style>body{margin:0;font:14px Arial;--primary:#1570ef}#w{width:720px;height:560px;border:1px solid #ddd}</style></head><body><div id="w"></div></body></html>`;

async function load(browser, { player = true } = {}) {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: await file(path.slice(1)) });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await page.goto(`${ORIGIN}/portal/`);
  await page.evaluate(({ CATALOG, ROOF, DETAILS, player }) => {
    window.__APP = { userOrgId: 'o' };
    window.calls = []; window.said = []; window.profile = { company_type: null, answered: { type: false } }; window.reject = '';
    const views = { roof: ROOF, details: DETAILS }, answers = {};
    const view = (stepId) => ({ run: { id: 'run_1', status: 'open', step_id: stepId, revision: window.calls.length + 1, answers: { ...answers } }, step: views[stepId], flow: { id: 'company_intake', kind: 'agentic' } });
    window.PlatformAPI = {
      baseUrl: () => `${location.origin}/v1/platform`,
      request: async (url, options = {}) => {
        const path = new URL(url).pathname, body = options.body || {};
        window.calls.push({ path, body: structuredClone(body) });
        const jump = path.match(/\/v1\/flows\/organizations\/o\/runs\/run_1\/jump$/), step = path.match(/\/v1\/flows\/organizations\/o\/runs\/run_1\/steps\/([a-z]+)$/);
        if (jump) return view(body.step_id);
        if (step) {
          if (window.reject) { const message = window.reject; window.reject = ''; throw Object.assign(new Error(message), { status: 400 }); }
          Object.assign(answers, body.answers);
          return view(step[1]);
        }
        throw Object.assign(new Error('not found'), { status: 404 });
      },
      publication: {
        read: async (org, source) => { window.calls.push({ read: `${source.provider}.${source.export}` }); return { status: 'ready', value: source.export === 'catalog' ? CATALOG : structuredClone(window.profile) }; },
        invoke: async (org, action, target, input, options) => { window.calls.push({ action, target, input: structuredClone(input), key: options?.idempotencyKey }); window.profile.company_type = input.company_type; return { value: window.profile }; }
      }
    };
    if (player) {
      window.registered = {};
      window.FirstMateAgenticFlow = { version: 'stub', registerSource: (name, definition) => { window.registered[name] = definition; } };
    }
  }, { CATALOG, ROOF, DETAILS, player });
  await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/flow-player.js?v=test` });
  await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/agentic-widgets.js?v=test` });
  return { page, errors };
}
/** Mounts a source the way the player mounts a widget: into its pane, with the conversation's answer and say(). */
const mount = (page, source, ctx) => page.evaluate(({ source, ctx }) => {
  const el = document.getElementById('w'); el.innerHTML = '';
  window.handle = window.FirstMateAgenticWidgets.sources[source].mount(el, { orgId: 'o', subject: {}, ...ctx, say: (text) => window.said.push(text), open() {}, close() {} });
}, { source, ctx });
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

test('every source registers with the agentic player, or wait in its queue when it is not loaded yet', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    let { page, errors } = await load(browser);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.registered).sort()), ['automations', 'guided_step', 'payments_setup', 'project_picker', 'setup_step', 'step']);
    assert.equal(await page.evaluate(() => typeof window.FirstMateFlows.prepareStep), 'function', 'the flow player lets a host draw a step');
    assert.deepEqual(errors, []);
    await page.close();
    ({ page, errors } = await load(browser, { player: false }));
    assert.deepEqual(await page.evaluate(() => (window.__fmAgenticSources || []).map(([name]) => name)), ['step', 'setup_step', 'guided_step', 'automations', 'project_picker', 'payments_setup']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a step as a widget: the flow player draws its blocks on the run, a sole choice answers it, the person says the answer', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    // No title: the agent's message is the question.
    await mount(page, 'step', { widget: { id: 'roof_step', source: 'step', step: 'roof', show_title: false }, flow: { steps: [{ id: 'roof', title: 'Roof type' }] }, conversation: { run: { id: 'run_1', answered: {} } } });
    await page.waitForSelector('#w .fmf-option[data-value="metal"]');
    assert.equal(await page.locator('#w .fmafw-head').count(), 0, 'no title');
    assert.equal(await page.locator('#w .fmf-label').first().innerText(), 'What do you mostly put on?');
    assert.deepEqual(await page.evaluate(() => window.calls.map((call) => [call.path, call.body])), [['/v1/flows/organizations/o/runs/run_1/jump', { step_id: 'roof' }]], 'showing it puts the run on the step');
    await shot(page, 'gp321-step-widget');
    await page.click('#w .fmf-option[data-value="metal"]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { path: '/v1/flows/organizations/o/runs/run_1/steps/roof', body: { answers: { roof_kind: 'metal' } } });
    assert.deepEqual(await page.evaluate(() => window.said), ['Metal'], 'the answer goes to the agent as the person\'s message');
    assert.equal(await page.locator('#w [data-fmafw-note]').innerText(), 'Saved');

    // With its title and two answers: Done answers the step; a refusal from the server stays in the widget.
    await page.evaluate(() => { window.said = []; window.calls = []; });
    await mount(page, 'step', { widget: { id: 'details_step', source: 'step', step: 'details' }, flow: { steps: [{ id: 'details', title: 'Details' }] }, conversation: { run: { id: 'run_1', answered: {} } } });
    await page.waitForSelector('#w input[data-key="notes"], #w textarea, #w input');
    assert.equal(await page.locator('#w .fmafw-head h3').innerText(), 'Details');
    await page.click('#w .fmf-option[data-value="shingle"]');
    assert.equal(await page.evaluate(() => window.said.length), 0, 'a choice beside another answer does not answer the step by itself');
    await page.fill('#w .fmf-field input, #w .fmf-field textarea', 'Steep roofs');
    await page.evaluate(() => { window.reject = 'Roof: pick one of the choices.'; });
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => document.querySelector('#w [data-fmafw-note]')?.classList.contains('is-error'));
    assert.equal(await page.locator('#w [data-fmafw-note]').innerText(), 'Roof: pick one of the choices.');
    assert.deepEqual(await page.evaluate(() => window.said), [], 'nothing said when it was not saved');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.calls.at(-1).body), { answers: { roof_kind: 'shingle', notes: 'Steep roofs' } });
    assert.deepEqual(await page.evaluate(() => window.said), ['Shingles; Steep roofs']);

    // Someone without a run (no project access) is told, and nothing is asked of the server.
    await page.evaluate(() => { window.calls = []; });
    await mount(page, 'step', { widget: { id: 'roof_step', source: 'step', step: 'roof' }, flow: { steps: [ROOF] }, conversation: { run: null } }).catch(() => {});
    assert.match(await page.locator('#w .fmafw-state').innerText(), /project access/);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a setup step as a widget: drawn by its own module, Done saves it with its published action', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    const conversation = { run: null, setup_steps: [COMPANY_TYPE] };
    await mount(page, 'setup_step', { widget: { id: 'company_type', source: 'setup_step', setup_step: 'company.type', show_title: false }, conversation });
    await page.waitForSelector('#w .gxc-tile[data-type="roofing_contractor"]');
    assert.equal(await page.locator('#w .fmafw-head').count(), 0, 'no title: the agent asked "What kind of company are you?"');
    assert.equal(await page.locator('#w .gxc-tile').count(), CATALOG.company_types.length + 1, 'every kind of company, and Other');
    assert.equal(await page.locator('#w [data-fmafw-done]').isDisabled(), true, 'Done waits for an answer');
    assert.equal(await page.locator('#w [data-fmafw-note]').innerText(), 'Choose the kind of company you are.');
    await page.fill('#w [data-search]', 'roofer');
    await page.press('#w [data-search]', 'Enter');
    await page.waitForFunction(() => !document.querySelector('#w [data-fmafw-done]').disabled);
    await shot(page, 'gp321-setup-step-widget');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    const saved = await page.evaluate(() => window.calls.find((call) => call.action));
    assert.deepEqual([saved.action, saved.target, saved.input], ['company-profile.save', { scope: 'organization', organizationId: 'o' }, { company_type: 'roofing_contractor' }]);
    assert.match(saved.key, /^agentic:company\.type:/);
    assert.deepEqual(await page.evaluate(() => window.said), ['Roofing contractor']);

    // With its title, as the setup shows it.
    await mount(page, 'setup_step', { widget: { id: 'company_type', source: 'setup_step', setup_step: 'company.type' }, conversation });
    await page.waitForSelector('#w .gxc-tile');
    assert.equal(await page.locator('#w .fmafw-head h3').innerText(), 'What kind of company are you?');
    // A setup step this person does not answer (not in the conversation's setup steps) is not drawn.
    await mount(page, 'setup_step', { widget: { id: 'services', source: 'setup_step', setup_step: 'company.services' }, conversation });
    assert.match(await page.locator('#w .fmafw-state').innerText(), /don’t answer this/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-465: a setup step's choices are every setup's choice row (.gxs-choices, flows/blocks/core.js). The widget loaded only
// the module family, so the row had no layout and the four "Who sells" answers lay one per line, each as wide as its
// words. A desktop shows the four as a 2x2 of square tiles; a phone stacks them, one as wide as the next.
const SALES_TEAM = { ...COMPANY_TYPE, id: 'company.sales_team', widget: 'sales_team', title: { key: 'gx_step_company_sales_team_title', text: 'Who does the sales in your company?' }, options: { part: 'sales_team' } };
test('a setup step with four answers: a 2x2 of square tiles on a desktop, stacked on a phone', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    await mount(page, 'setup_step', { widget: { id: 'sales_team', source: 'setup_step', setup_step: 'company.sales_team', show_title: false }, conversation: { run: null, setup_steps: [SALES_TEAM] } });
    await page.waitForSelector('#w .gxs-choices > .gxs-choice[data-team="no_sales"]');
    await page.waitForTimeout(400);
    const boxes = () => page.$$eval('#w .gxs-choice', (tiles) => tiles.map((tile) => { const r = tile.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
    const desk = await boxes();
    await shot(page, 'gp465-desktop');
    assert.equal(desk.length, 4);
    assert.deepEqual([desk[0].y === desk[1].y, desk[2].y === desk[3].y, desk[2].y > desk[0].y + desk[0].h, desk[0].x === desk[2].x, desk[1].x === desk[3].x], [true, true, true, true, true], `two rows of two: ${JSON.stringify(desk)}`);
    for (const box of desk) assert.ok(Math.abs(box.w - box.h) <= 1 && box.w >= 180, `square tiles: ${JSON.stringify(box)}`);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(400);
    const phone = await boxes();
    await shot(page, 'gp465-phone');
    assert.ok(phone.every((box, i) => box.x === phone[0].x && box.w === phone[0].w && (!i || box.y > phone[i - 1].y)), `stacked on a phone: ${JSON.stringify(phone)}`);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-350: the CRM setup's lead sources step (leads-setup.js) said its question, "Where do your leads come from?", as the
// person's reply: the module had no summary. The person's answer is what they picked, in words, and never the title.
const LEAD_SOURCES = { id: 'leads.sources', version: 1, widget: 'lead_sources', title: { key: 'gx_step_leads_sources_title', text: 'Where do your leads come from?' },
  ui: { widget: 'module', module: '/libraries/setup-steps/leads-setup.js?v=test' }, options: { part: 'sources' }, writes: { action: 'leads.setup.save', target: 'organization' }, answered: false, ensured: false };
test('the lead sources setup step says the sources picked, never its question', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    await page.evaluate(() => { window.PlatformAPI.publication.read = async () => ({ status: 'ready', value: { answers: {} } }); });
    await mount(page, 'setup_step', { widget: { id: 'lead_sources', source: 'setup_step', setup_step: 'leads.sources' }, conversation: { run: null, setup_steps: [LEAD_SOURCES] } });
    await page.waitForSelector('#w [data-source="services"]');
    await page.click('#w [data-source="services"]');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    const saved = await page.evaluate(() => window.calls.find((call) => call.action));
    assert.deepEqual([saved.action, saved.input], ['leads.setup.save', { part: 'sources', sources: ['phone', 'website', 'services'] }]);
    assert.deepEqual(await page.evaluate(() => window.said), ['Phone calls, Website forms, Lead services']);
    // Nothing picked: a plain "Done", not the question.
    for (const id of ['phone', 'website', 'services']) await page.click(`#w [data-source="${id}"]`);
    await page.evaluate(() => { window.said = []; });
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.said), ['Done']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-327: a page of a guided setup as a widget (`guided_step`): the appointments setup's own pages (appointments-setup.js,
// FLOW_MODULES appointments-kind / -texting / -done), one page per kind (`each`), the answers carried from widget to
// widget as the setup's selections, and the finish completing the setup through the guided runtime.
const timing = { mode: 'timed', exact: false, window_minutes: 120, duration_minutes: 60, duration_days: 1 };
const STATUS = { answered: { kinds: true, types: false }, no_sales: false, workforce: 'crews', kinds: [
  { id: 'sales_visit', label: 'Sales visit', category: 'sales', custom: false, reminder: false, on_my_way: false, offered: ['me', 'salesperson'], attendees: ['me'], timing, answered: false },
  { id: 'install', label: 'Install', category: 'production', custom: false, reminder: false, on_my_way: false, offered: ['crews'], attendees: ['crews'], timing: { ...timing, mode: 'days' }, answered: false }] };
const APPT_CATALOG = { kinds: [{ id: 'sales_visit', label: copy('Sales visit'), category: 'sales', offer: ['me', 'salesperson'] }, { id: 'install', label: copy('Install'), category: 'production', offer: ['crews'] }],
  categories: [{ id: 'sales', label: copy('Sales') }, { id: 'production', label: copy('Production') }],
  attendees: [{ id: 'me', label: copy('Me') }, { id: 'salesperson', label: copy('A salesperson') }, { id: 'crews', label: copy('Crews') }] };
const APPOINTMENTS = { id: 'appointments.setup', steps: [
  { id: 'types', widget: 'appointments-kind', title: copy('Your appointment types'), options: {}, each: { read: 'appointment-setup.status', args: {}, path: 'kinds', row_key: 'id' } },
  { id: 'types_texting', widget: 'appointments-texting', title: copy('Set up your business phone'), options: {} },
  { id: 'types_done', widget: 'appointments-done', title: copy('Your appointment types are ready'), options: {} }] };
const guidedWidget = (id, step, more = {}) => ({ id, source: 'guided_step', config: { experience: 'appointments.setup', step, ...more } });
async function appointments(page){
  await page.evaluate(({ STATUS, APPT_CATALOG, APPOINTMENTS }) => {
    window.PlatformAPI.publication = {
      read: async (org, source) => { window.calls.push({ read: `${source.provider}.${source.export}` }); return { status: 'ready', value: structuredClone(source.export === 'catalog' ? APPT_CATALOG : STATUS) }; },
      invoke: async (org, action, target, input) => { window.calls.push({ action, input: structuredClone(input) }); return { value: action === 'comms.setup.status' ? { phone: { registration: 'none' }, done: {} } : {} }; }
    };
    window.FirstMateGuides = { L: (copy, fallback) => copy && typeof copy === 'object' ? copy.text : fallback ?? copy, where: () => ({ tab: 'portal.scheduling', projectId: '' }),
      experience: (id) => id === APPOINTMENTS.id ? APPOINTMENTS : null,
      api: { complete: async (id, body) => { window.calls.push({ complete: id, body: structuredClone(body) }); return { result: {} }; }, preview: async () => ({}) } };
  }, { STATUS, APPT_CATALOG, APPOINTMENTS });
}

test('a guided setup page as a widget: one page per kind, the business phone offer, and the finish completes the setup', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    await appointments(page);
    // Each kind: its own page from the setup's module, Next between them, Back to the one before.
    await mount(page, 'guided_step', { widget: guidedWidget('appointment_types', 'types') });
    await page.waitForSelector('#w [data-gxa-kind="sales_visit"]');
    assert.equal(await page.locator('#w .fmafw-page-title').innerText(), 'Sales visit');
    assert.equal(await page.locator('#w [data-fmafw-done]').innerText(), 'Next');
    assert.equal(await page.locator('#w .gxa-actions').count(), 0, 'the page draws no buttons of its own: the widget\'s are its footer');
    await page.click('#w [data-gxa-toggle="reminder"]');
    await shot(page, 'gp327-kind-page');
    await page.click('#w [data-fmafw-done]');
    await page.waitForSelector('#w [data-gxa-kind="install"]');
    assert.equal(await page.locator('#w [data-fmafw-done]').innerText(), 'Done');
    assert.equal(await page.locator('#w .fmafw-second:not([hidden])').innerText(), 'Back');
    await page.click('#w .fmafw-second:not([hidden])');
    await page.waitForSelector('#w [data-gxa-kind="sales_visit"]');
    assert.equal(await page.locator('#w [data-gxa-toggle="reminder"]').getAttribute('aria-checked'), 'true', 'Back keeps what was answered');
    await page.click('#w [data-fmafw-done]');
    await page.waitForSelector('#w [data-gxa-kind="install"]');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.said), ['Sales visit, Install (Texts need the business phone, which is not set up yet.)']);
    assert.equal(await page.evaluate(() => window.calls.filter((call) => call.read === 'appointment-setup.status').length), 2, 'the rows, and the first page\'s own read; later pages carry on from it');

    // The business phone offer: the page's own Skip is the widget's second button.
    await mount(page, 'guided_step', { widget: guidedWidget('business_phone', 'types_texting') });
    await page.waitForSelector('#w .gxa-texts');
    assert.equal(await page.locator('#w .gxa-text strong').allInnerTexts().then((list) => list.join()), 'Sales visit', 'the texts waiting on the phone');
    assert.equal(await page.locator('#w [data-fmafw-done]').innerText(), 'Set up phone');
    await page.click('#w .fmafw-second:not([hidden])');
    await page.waitForFunction(() => window.said.length === 2);
    assert.equal(await page.evaluate(() => window.said[1]), 'Skip for now');

    // The finish: Finish setup completes the setup with the answers (its completion action, on the server), no detour.
    await mount(page, 'guided_step', { widget: guidedWidget('appointments_finish', 'types_done', { complete: true, skip: false }) });
    await page.waitForSelector('#w [data-gxa-type="install"]');
    assert.equal(await page.locator('#w [data-fmafw-done]').innerText(), 'Finish setup');
    assert.equal(await page.locator('#w .fmafw-second:not([hidden])').count(), 0);
    await shot(page, 'gp327-finish');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 3);
    assert.equal(await page.evaluate(() => window.said[2]), 'Finished the setup: Sales visit, Install');
    const done = await page.evaluate(() => window.calls.find((call) => call.complete));
    assert.equal(done.complete, 'appointments.setup');
    assert.equal(done.body.tab, 'portal.scheduling');
    assert.deepEqual(done.body.selections.appointment_types.map((type) => [type.id, type.reminder, type.attendees]), [['sales_visit', true, ['me']], ['install', false, ['crews']]]);
    assert.equal(await page.evaluate(() => window.calls.some((call) => call.action === 'appointments.setup.apply')), false, 'the guided runtime runs the action, not the widget');

    // No text asked for: the business phone page is passed (said, and the widget goes).
    await page.evaluate(() => { window.said = []; });
    await mount(page, 'guided_step', { orgId: 'p', widget: guidedWidget('appointment_types', 'types') });
    await page.waitForSelector('#w [data-gxa-kind="sales_visit"]');
    await page.click('#w [data-fmafw-done]');
    await page.waitForSelector('#w [data-gxa-kind="install"]');
    await page.click('#w [data-fmafw-done]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.equal(await page.evaluate(() => window.said[0]), 'Sales visit, Install');
    await mount(page, 'guided_step', { orgId: 'p', widget: guidedWidget('business_phone', 'types_texting') });
    await page.waitForFunction(() => window.said.length === 2);
    assert.equal(await page.evaluate(() => window.said[1]), 'Nothing to set up here.');
    // A step the setup does not have says so.
    await mount(page, 'guided_step', { widget: guidedWidget('nowhere', 'nowhere') });
    await page.waitForSelector('#w .fmafw-state');
    assert.match(await page.locator('#w .fmafw-state').innerText(), /not available here/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-394: Forward's hosted application as a large widget, through the payment setup window's own embed (payments-setup.js).
test('payments setup: Forward\'s application in the widget; its finishing page says it is submitted; already in, Continue says it', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await load(browser);
    await page.route(`${ORIGIN}/portal/payments-setup-complete.html`, async (route) => route.fulfill({ contentType: 'text/html', body: await file('portal/payments-setup-complete.html') }));
    await page.evaluate((origin) => {
      window.signup = [{ link: { url: `${origin}/portal/payments-setup-complete.html` } }];
      window.PaymentsAPI = {
        merchantBoarding: {
          hostedSignup: async (org) => { window.calls.push({ signup: org }); const next = window.signup.shift(); if (next instanceof Error) throw next; return next; },
          getApplication: async () => ({ merchant_config: { forward: { boarding_status: 'IN_REVIEW' } } })
        },
        merchantConfig: { get: async (org) => { window.calls.push({ outcome: org }); return { merchant_config: { forward: { application_id: 'app_1' } } }; } },
        intake: { readiness: async () => ({ readiness: { ready: false } }) }
      };
      window.mountPayments = () => { const el = document.getElementById('w'); el.innerHTML = ''; window.dones = 0;
        window.handle?.destroy?.();
        window.handle = window.FirstMateAgenticWidgets.sources.payments_setup.mount(el, { orgId: 'o', subject: {}, widget: { id: 'payments_setup', source: 'payments_setup' }, say: (text) => window.said.push(text), done: () => { window.dones++; } }); };
    }, ORIGIN);
    assert.equal(await page.evaluate(() => window.FirstMateAgenticWidgets.sources.payments_setup.size), 'large', 'to the edges on a desktop, a pane on a phone');
    await page.evaluate(() => window.mountPayments());
    const frame = page.frameLocator('#w .fmafw-pay-frame iframe');
    await frame.locator('#close').waitFor();
    assert.equal(await page.locator('#w [data-fmafw-pay-state]').isHidden(), true, 'the application fills the widget');
    const box = await page.locator('#w .fmafw-pay-frame iframe').boundingBox(), host = await page.locator('#w').boundingBox();
    assert.ok(Math.abs(box.width - host.width) <= 2 && box.height >= host.height - 2, 'edge to edge');
    assert.deepEqual(await page.evaluate(() => window.said), [], 'nothing said while the person fills it in');
    await shot(page, 'gp394-payments-open');
    await frame.locator('#close').click();
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.said), ['I submitted the payments application']);
    assert.ok(await page.evaluate(() => window.calls.filter((call) => call.outcome === 'o').length >= 1), 'Forward\'s answer recorded (outcome)');
    await page.waitForFunction(() => window.dones === 1);

    // Already submitted: shown, nothing said until Continue.
    await page.evaluate(() => { window.said = []; window.signup = [{ already_submitted: true }]; window.mountPayments(); });
    await page.waitForSelector('#w [data-fmafw-pay-continue]:not([hidden])');
    assert.equal(await page.locator('#w [data-fmafw-pay-text]').innerText(), 'Your application is submitted. Forward will review it.');
    assert.deepEqual(await page.evaluate(() => window.said), []);
    await page.click('#w [data-fmafw-pay-continue]');
    assert.deepEqual(await page.evaluate(() => window.said), ['I submitted the payments application']);

    // A failure offers Try again; a refusal says who can; a link that is not Forward's is never opened.
    await page.evaluate(() => { window.said = []; window.signup = [Object.assign(new Error('Forward is busy.'), { status: 502 }), { already_submitted: true }]; window.mountPayments(); });
    await page.waitForSelector('#w [data-fmafw-pay-retry]:not([hidden])');
    assert.equal(await page.locator('#w [data-fmafw-pay-text]').innerText(), 'Forward is busy.');
    await page.click('#w [data-fmafw-pay-retry]');
    await page.waitForSelector('#w [data-fmafw-pay-continue]:not([hidden])');
    await page.evaluate(() => { window.signup = [Object.assign(new Error('Forbidden'), { status: 403 })]; window.mountPayments(); });
    await page.waitForFunction(() => /company settings/.test(document.querySelector('#w [data-fmafw-pay-text]')?.textContent || ''));
    assert.equal(await page.locator('#w [data-fmafw-pay-retry]').isHidden(), true);
    await page.evaluate(() => { window.signup = [{ link: { url: 'https://forward.example.com/apply' } }]; window.mountPayments(); });
    await page.waitForSelector('#w [data-fmafw-pay-retry]:not([hidden])');
    assert.equal(await page.locator('#w .fmafw-pay-frame iframe').getAttribute('src'), null);
    assert.deepEqual(await page.evaluate(() => window.said), []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
