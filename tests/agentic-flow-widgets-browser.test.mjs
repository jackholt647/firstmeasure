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
  services: [{ id: 're_roof', label: copy('Re-roofs') }]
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

test('both sources register with the agentic player, or wait in its queue when it is not loaded yet', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    let { page, errors } = await load(browser);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.registered).sort()), ['setup_step', 'step']);
    assert.equal(await page.evaluate(() => typeof window.FirstMateFlows.prepareStep), 'function', 'the flow player lets a host draw a step');
    assert.deepEqual(errors, []);
    await page.close();
    ({ page, errors } = await load(browser, { player: false }));
    assert.deepEqual(await page.evaluate(() => (window.__fmAgenticSources || []).map(([name]) => name)), ['step', 'setup_step']);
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
