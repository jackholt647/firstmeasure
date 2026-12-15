import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
// The flows service first, as the app loads it (contracts and the calls service import each other).
await import('../flows/service.ts');
const { flowDefinitionSchema } = await import('../flows/contracts.ts');

// GP-319: the dev console's Agentic flows section and the agentic flow editor (libraries/flows/agentic-flow-editor.js)
// against stubbed routes whose checks are the real contract (flowSchemaV2 and its superRefine). It lists the flow the
// open workspace announced, edits the instructions and an opening line, adds a catalog widget from the picker (host
// widgets and the whole catalog) to the flow and a step, shows the contract's issues beside their field, saves the
// organization's copy (expected_version 0 over the library default) and the library entry, and tells the workspace.
// node --import tsx --test tests/agentic-flow-editor-browser.test.mjs (CHROME_PATH: a Chrome or Chromium;
// AGENTIC_SCREENSHOTS=<dir> keeps screenshots)

const lib = (file) => readFile(new URL('../../libraries/' + file, import.meta.url), 'utf8');
const ORG = 'org_dev';
const SHOTS = process.env.AGENTIC_SCREENSHOTS || '';
const FLOW = {
  schema_version: 2, kind: 'agentic', name: 'Generate Proposal', icon: 'fa-file-signature', start: 'measurements',
  steps: [
    { id: 'measurements', title: 'Confirm the measurements', blocks: [], agent: { say: [], instructions: 'Pull the roof measurements.', widgets: ['measurements'] } },
    { id: 'generate', title: 'Generate the proposal', blocks: [], agent: { say: [], widgets: ['preview'] } }
  ],
  agent: {
    title: 'Generate Proposal', instructions: 'You build a roofing proposal with the person.', open: 'measurements', subject: 'document',
    opening: [{ content: 'I pulled in the measurements for your project. What would you like to do?', suggested_replies: ['Shingle roof', 'Metal roof'], widgets: ['measurements'] }],
    widgets: [{ id: 'measurements', label: 'Measurements', source: 'host' }, { id: 'preview', label: 'Preview', source: 'host' }]
  },
  metadata: { code_files: [{ label: 'Proposal tools', path: 'public/v1/documents/proposal-assistant.ts' }] }
};
// Read as the flows API answers: decoded and parsed by the contract.
const parsed = (definition) => flowDefinitionSchema.safeParse(definition);
assert.ok(parsed(FLOW).success, JSON.stringify(parsed(FLOW).error?.issues));
const refusal = (result) => ({ ok: false, error: 'flow_invalid', message: result.error.issues[0].message, details: { issues: result.error.issues.slice(0, 12).map((issue) => ({ path: issue.path.join('.'), message: issue.message })) } });

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px Arial"><main>Documents</main>
<script>window.__APP={userOrgId:${JSON.stringify(ORG)}};window.reloads=[];window.saved=[];addEventListener('fm:agentic-flow:saved',e=>saved.push(e.detail));
// What the workspace (libraries/flows/agentic.js) does on development: announce itself, and again when asked.
const announce=()=>dispatchEvent(new CustomEvent('fm:agentic-flow:open',{detail:{key:'proposal:doc_1',orgId:${JSON.stringify(ORG)},flowId:'proposal_generate',name:'Generate Proposal',
 widgets:{measurements:{label:'Measurements',files:['public/libraries/apps/proposals/agentic-builder.js']},preview:{label:'Preview'},send:{label:'Send'}},
 files:[{label:'Documents widgets',path:'public/libraries/apps/documents/project.js'}],reload:(d)=>reloads.push(d)}}));
addEventListener('fm:agentic-flow:query',announce);</script>`;

test('agentic flow editor: list, edit, widget picker, contract issues, save the organization copy and the library entry', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/srv/agents/cache/ms-playwright/chromium-1217/chrome-linux64/chrome', headless: true });
  const calls = [];
  let version = 0, current = structuredClone(FLOW), libraryRevision = 3;
  try {
    const tab = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.route('http://agentic.test/**', async (route) => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname, method = request.method();
      const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      const body = request.postData() ? JSON.parse(request.postData()) : null;
      if (p.startsWith('/libraries/')) return route.fulfill({ contentType: p.endsWith('.css') ? 'text/css' : p.endsWith('.json') ? 'application/json' : 'application/javascript', body: await lib(p.replace(/^\/libraries\//, '')) });
      if (p === '/v1/signup-sandbox/development/console') return json({ ok: true, sections: { setup: false } });
      calls.push({ method, path: p + url.search, body });
      const flows = `/v1/flows/organizations/${ORG}/flows`;
      if (p === flows && method === 'GET') return json({ ok: true, flows: [], templates: [{ id: 'proposal_generate', title: 'Generate Proposal', definition: FLOW }, { id: 'call_intro', title: 'Intro call', definition: { kind: 'call' } }], can_edit: true });
      if (p === `${flows}/proposal_generate` && method === 'GET') return json({ ok: true, flow: { id: 'proposal_generate', version, status: 'published', definition: parsed(current).data } });
      if (p === `${flows}/preview`) { const result = parsed(body.definition); return result.success ? json({ ok: true, step: {} }) : json(refusal(result), 400); }
      if (p === `${flows}/proposal_generate` && method === 'PUT') {
        const result = parsed(body.definition);
        if (!result.success) return json(refusal(result), 400);
        if (body.expected_version !== version) return json({ ok: false, error: 'flow_changed', message: 'changed' }, 409);
        version += 1; current = result.data;
        return json({ ok: true, flow: { id: 'proposal_generate', version, status: 'published', definition: result.data } });
      }
      if (p === '/v1/config-library/entries/flow_template/proposal_generate' && method === 'GET') return json({ ok: true, entry: { kind: 'flow_template', id: 'proposal_generate', revision: libraryRevision, data: { name: 'Generate Proposal', plays: true, definition: FLOW } } });
      if (p === '/v1/config-library/entries/flow_template/proposal_generate' && method === 'PUT') {
        const result = parsed(body.data.definition);
        if (!result.success) return json({ ok: false, error: 'invalid', message: 'invalid', details: { errors: result.error.issues.map((issue) => issue.message) } }, 400);
        libraryRevision += 1;
        return json({ ok: true, changed: true, entry: { kind: 'flow_template', id: 'proposal_generate', revision: libraryRevision, data: body.data } });
      }
      if (p.startsWith('/v1/')) return json({ ok: false, error: 'not_found', message: `Route ${method}:${p} not found` }, 404);
      return route.fulfill({ contentType: 'text/html', body: PAGE });
    });
    await tab.goto('http://agentic.test/');
    await tab.evaluate(async () => { await (await import('/libraries/dev-console/dev-console.js')).mount(); });
    await tab.waitForFunction(() => window.FirstMateDevConsole?.sections().includes('agentic-flows'));
    await tab.evaluate(() => window.FirstMateDevConsole.open('agentic-flows'));
    const pane = tab.locator('[data-dc-pane="agentic-flows"]');
    const shot = async (name) => { if (SHOTS) await tab.screenshot({ path: `${SHOTS}/${name}.png` }); };
    await tab.evaluate(() => document.querySelector('.fm-dc-expand').click());

    // The list: the flow open on this page (announced on query), and the library's agentic flows only.
    await pane.locator('text=Open on this page').waitFor();
    assert.equal(await pane.locator('[data-af-open="proposal:doc_1"]').count(), 1);
    assert.equal(await pane.locator('[data-af-open="proposal_generate"]').count(), 1, 'the library default is listed');
    assert.equal(await pane.locator('[data-af-open="call_intro"]').count(), 0, 'a call script is not');
    await shot('1-list');
    await pane.locator('[data-af-open="proposal:doc_1"]').click();

    // Agent: instructions, header, opening line with its replies.
    const instructions = pane.locator('[data-af-path="agent.instructions"]');
    await instructions.waitFor();
    assert.equal(await instructions.inputValue(), FLOW.agent.instructions);
    assert.match(await pane.locator('.fm-dc-intro').innerText(), /library default/);
    await instructions.fill('You build a roofing proposal. Use the default calculations.');
    assert.equal(await pane.locator('[data-af-dirty]').isVisible(), true, 'typing marks the draft unsaved');
    assert.equal(await instructions.evaluate((el) => document.activeElement === el), true, 'and keeps the focus');
    await pane.locator('[data-af-lines="agent.opening.0.suggested_replies"]').fill('Shingle roof\nMetal roof\nTile roof');

    await shot('2-agent');
    // The picker: the surface's widgets not declared yet, and every catalog widget grouped by app.
    await pane.locator('[data-af-tab="widgets"]').click();
    const declare = pane.locator('[data-af-declare]');
    const groups = await declare.evaluate((select) => [...select.querySelectorAll('optgroup')].map((group) => [group.label, group.querySelectorAll('option:not([disabled])').length]));
    assert.deepEqual(groups[0], ["The surface's widgets", 1], 'send: the one host widget not declared');
    const catalog = JSON.parse(await lib('platform-widgets/catalog.json'));
    assert.deepEqual(groups[1], ["Social posts", 4]);
    assert.equal(groups.slice(2).reduce((sum, [, count]) => sum + count, 0), catalog.length, 'every catalog widget is offered');
    await declare.selectOption('platform:scope.measurements@1');
    const card = pane.locator('[data-af-widget="scope_measurements"]');
    await card.waitFor();
    assert.match(await card.innerText(), /catalog/);
    await declare.selectOption('host:send');
    await pane.locator('[data-af-widget="send"]').waitFor();
    await shot('3-widgets');

    // A step's widgets: add the declared catalog widget, and a new catalog widget straight from the step.
    await pane.locator('[data-af-tab="steps"]').click();
    await pane.locator('[data-af-list="steps.1.agent.widgets"]').selectOption('flow:scope_measurements');
    await pane.locator('[data-af-list="steps.1.agent.widgets"]').selectOption('platform:reports.roof@1');
    await pane.locator('[data-af-path="steps.1.agent.instructions"]').fill('Generate it from the default configuration, then show the preview.');

    // The contract's checks: a step naming a widget the flow does not declare, shown beside the field.
    await pane.locator('[data-af-tab="json"]').click();
    const whole = JSON.parse(await pane.locator('[data-af-whole]').inputValue());
    whole.steps[0].agent.widgets.push('ghost');
    await pane.locator('[data-af-whole]').fill(JSON.stringify(whole));
    await pane.locator('[data-af-apply-json]').click();
    await pane.locator('[data-af-check]').click();
    await pane.locator('.fm-dc-af-issues').waitFor();
    assert.match(await pane.locator('.fm-dc-af-issues').innerText(), /steps\.0\.agent\.widgets\.1\s+"ghost" is not one of this flow's widgets/);
    await pane.locator('[data-af-goto="steps.0.agent.widgets.1"]').click();
    assert.equal(await pane.locator('[data-af-tab="steps"]').getAttribute('aria-pressed'), 'true', 'an issue opens its tab');
    await shot('4-steps-issue');
    assert.match(await pane.locator('[data-af-chips="steps.0.agent.widgets"]').locator('..').innerText(), /is not one of this flow's widgets/);
    await pane.locator('[data-af-unlist="steps.0.agent.widgets"][data-af-id="ghost"]').click();
    await pane.locator('[data-af-check]').click();
    await tab.waitForFunction(() => !document.querySelector('.fm-dc-af-issues'));

    // Removing a declared widget takes it out of every list that names it.
    await pane.locator('[data-af-tab="widgets"]').click();
    await pane.locator('[data-af-drop="reports_roof"]').click();

    // Save for this organization: a new copy over the library default, published, and the workspace reads it again.
    await pane.locator('[data-af-save-org]').click();
    await tab.waitForFunction(() => window.saved.length === 1);
    const put = calls.find((call) => call.method === 'PUT' && call.path.endsWith('/flows/proposal_generate'));
    assert.equal(put.body.expected_version, 0);
    assert.equal(put.body.publish, true);
    const saved = put.body.definition;
    assert.equal(saved.agent.instructions, 'You build a roofing proposal. Use the default calculations.');
    assert.deepEqual(saved.agent.opening[0].suggested_replies, ['Shingle roof', 'Metal roof', 'Tile roof']);
    assert.deepEqual(saved.agent.widgets.find((w) => w.id === 'scope_measurements'), { id: 'scope_measurements', label: 'Measurements', source: 'platform', widget: 'scope.measurements', version: '1', config: {}, description: catalog.find((w) => w.id === 'scope.measurements').description });
    assert.deepEqual(saved.agent.widgets.find((w) => w.id === 'send'), { id: 'send', label: 'Send', source: 'host' });
    assert.equal(saved.agent.widgets.some((w) => w.id === 'reports_roof'), false, JSON.stringify(saved));
    assert.deepEqual(saved.steps[1].agent.widgets, ['preview', 'scope_measurements']);
    assert.equal(saved.steps[1].agent.instructions, 'Generate it from the default configuration, then show the preview.');
    assert.equal(await tab.evaluate(() => window.reloads.length), 1);
    assert.match(await pane.locator('.fm-dc-intro').innerText(), /this organization's copy v1/);
    assert.equal(await pane.locator('[data-af-dirty]').isVisible(), false);

    // The code behind it: the host widget's module, the domain tools the definition names, the platform's files.
    await pane.locator('[data-af-tab="code"]').click();
    const code = await pane.innerText();
    for (const file of ['public/libraries/apps/proposals/agentic-builder.js', 'public/libraries/apps/documents/project.js', 'public/v1/documents/proposal-assistant.ts', 'public/v1/flows/contracts.ts', 'public/libraries/platform-widgets/catalog.json']) assert.ok(code.includes(file), file);
    assert.equal(await pane.locator('a[href="/libraries/apps/proposals/agentic-builder.js"]').count(), 1, 'a browser file opens as served');
    await shot('5-code');
    assert.match(await pane.locator('a[href$="public/v1/flows/contracts.ts"]').getAttribute('href'), /^https:\/\/github\.com\/jackholt647\/firstmeasure\/blob\//);

    // Save to the library: the entry keeps its other fields and gets this definition.
    await pane.locator('[data-af-tab="agent"]').click();
    await pane.locator('[data-af-path="agent.title"]').fill('Generate a proposal');
    await pane.locator('[data-af-save-library]').click();
    await tab.waitForFunction(() => document.querySelector('.fm-dc-toast')?.textContent === 'Saved to the library');
    const library = calls.find((call) => call.method === 'PUT' && call.path.startsWith('/v1/config-library/'));
    assert.equal(library.body.expected_revision, 3);
    assert.equal(library.body.data.plays, true);
    assert.equal(library.body.data.definition.agent.title, 'Generate a proposal');

    // A second organization save is over version 1.
    await pane.locator('[data-af-save-org]').click();
    await tab.waitForFunction(() => window.saved.length === 2);
    assert.equal(calls.filter((call) => call.method === 'PUT' && call.path.endsWith('/flows/proposal_generate'))[1].body.expected_version, 1);

    // GP-343: outside the console (the workspace's Edit agent) the editor loads the console's stylesheet once and wears
    // its scope, so fields and buttons are drawn as in the console rather than as raw browser controls.
    assert.equal(await tab.locator('link[data-fm-dc-editor]').count(), 0, 'inside the console it adds nothing');
    const outside = await tab.evaluate(async () => {
      const { mountAgenticFlowEditor } = await import('/libraries/flows/agentic-flow-editor.js');
      const api = async (path) => (await fetch(path, { headers: { Accept: 'application/json' } })).json();
      const mounts = [1, 2].map(() => { const body = document.createElement('div'); document.querySelector('main').append(body); mountAgenticFlowEditor(body, { api, orgId: 'org_dev', flowId: 'proposal_generate' }); return body; });
      await new Promise((resolve) => { const wait = () => mounts[0].querySelector('.fm-dc-field') ? resolve() : setTimeout(wait, 50); wait(); });
      const style = (selector) => getComputedStyle(mounts[0].querySelector(selector));
      await new Promise((resolve) => { const wait = () => style('.fm-dc-field').display === 'grid' ? resolve() : setTimeout(wait, 50); setTimeout(resolve, 3000); wait(); });
      return { scoped: mounts.every((body) => body.classList.contains('fm-dc-scope')), links: document.querySelectorAll('link[data-fm-dc-editor]').length, field: style('.fm-dc-field').display, radius: style('.fm-dc-btn').borderRadius, accent: style('.fm-dc-tabs button[aria-pressed=true]').color };
    });
    assert.deepEqual(outside, { scoped: true, links: 1, field: 'grid', radius: '7px', accent: 'rgb(105, 65, 198)' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-363: talking to the editor. The chat column (libraries/flows/agentic-flow-chat.js) beside the tabs on a wide panel
// (its own tab on a narrow one), what the agent is doing while it works (platform events, a stubbed PlatformRealtime),
// the editor reading the flow again the moment the agent saves (before its reply) and telling the workspace, the
// Beginning tab (the definition's beginning conditions and the server's answer), Restart through the workspace, and a
// manual save marked as an in-app tweak.
test('agentic flow editor: the chat changes the flow while it works, the beginning conditions and Restart', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/srv/agents/cache/ms-playwright/chromium-1217/chrome-linux64/chrome', headless: true });
  const calls = [];
  let version = 1, current = structuredClone(FLOW);
  try {
    const tab = await browser.newPage({ viewport: { width: 1300, height: 860 } }), errors = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    const flows = `/v1/flows/organizations/${ORG}/flows`, agentic = `/v1/flows/organizations/${ORG}/agentic/proposal_generate`;
    await tab.route('http://agentic.test/**', async (route) => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname, method = request.method();
      const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      const body = request.postData() ? JSON.parse(request.postData()) : null;
      if (p.startsWith('/libraries/')) return route.fulfill({ contentType: p.endsWith('.css') ? 'text/css' : p.endsWith('.json') ? 'application/json' : 'application/javascript', body: await lib(p.replace(/^\/libraries\//, '')) });
      calls.push({ method, path: p + url.search, body });
      if (p === `${flows}/proposal_generate` && method === 'GET') return json({ ok: true, flow: { id: 'proposal_generate', version, status: 'published', definition: parsed(current).data } });
      if (p === `${flows}/proposal_generate` && method === 'PUT') { version += 1; current = body.definition; return json({ ok: true, flow: { id: 'proposal_generate', version, status: 'published', definition: parsed(current).data } }); }
      if (p === `${agentic}/editor/conversation`) return json({ ok: true, where: 'organization', thread: { id: 'thr_1' }, messages: [{ role: 'assistant', content: 'Ask me anything about **Generate Proposal**.', data: { suggested_replies: ['What does it do first?'] } }] });
      if (p === `/v1/agents/organizations/${ORG}/agents/assistant/threads/thr_1/messages`) {
        // While the turn runs: a step, then the save (the editor reloads from it), then the reply.
        await tab.evaluate(() => window.__rt.handler({ payload: { flow_id: 'proposal_generate', at: Date.now(), kind: 'tool_start', name: 'agentic_editor_change', label: 'Changing the flow' } }));
        await tab.locator('.fm-dc-afc-steps li.is-running').waitFor();
        version += 1;
        current = { ...structuredClone(current), agent: { ...structuredClone(current.agent), instructions: 'Shorter instructions.' } };
        const render = { type: 'agentic_editor_saved', flow_id: 'proposal_generate', saved_to: 'organization', version, revision: 0, note: 'Shorter instructions' };
        await tab.evaluate((render) => { window.__rt.handler({ payload: { flow_id: 'proposal_generate', at: Date.now(), kind: 'tool_end', name: 'agentic_editor_change', ok: true, label: 'Changing the flow' } }); window.__rt.handler({ payload: { flow_id: 'proposal_generate', at: Date.now(), kind: 'saved', label: 'Saved this organization\'s copy (v2)', render } }); }, render);
        await tab.waitForFunction(() => document.querySelector('[data-af-path="agent.instructions"]')?.value === 'Shorter instructions.');
        return json({ ok: true, user_message: { role: 'user', content: body.message }, assistant_message: { role: 'assistant', content: 'I shortened the instructions.', data: { renders: [render], trace: [{ tool: 'agentic_editor_change', ok: true }] } }, renders: [render] });
      }
      if (p === `${agentic}/beginning`) return json({ ok: true, beginning: { flow_id: 'proposal_generate', where: 'organization', subject: 'document', opening: current.agent.opening, written: false,
        setup_steps: [{ id: 'company.type', title: 'What kind of company are you?', widget: 'setup_step.company.type', answered: true, ensured: true }], prompt: '## Generate Proposal (an agentic flow)\nYou are the left side…' } });
      if (p.startsWith('/v1/')) return json({ ok: false, error: 'not_found', message: `Route ${method}:${p} not found` }, 404);
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px Arial"><main></main>' });
    });
    await tab.goto('http://agentic.test/');
    await tab.evaluate(async (org) => {
      // Both editors watch the same topic: an event reaches each, as the stream delivers it.
      const handlers = [];
      window.PlatformRealtime = { subscribe: (orgId, prefix, handler) => { handlers.push(handler); window.__rt = { orgId, prefix, handler: (message) => handlers.forEach((each) => each(message)) }; return () => {}; } };
      window.reloads = []; window.restarts = 0; window.toasts = [];
      const { mountAgenticFlowEditor } = await import('/libraries/flows/agentic-flow-editor.js');
      const api = async (path, opts = {}) => { const response = await fetch(path, { method: opts.method || 'GET', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }); const data = await response.json(); if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status, body: data }); return data; };
      const host = { widgets: [{ id: 'measurements' }, { id: 'preview' }], subject: { document_id: 'doc_1' }, reload: (d) => window.reloads.push(d), restart: async () => { window.restarts += 1; return true; } };
      const wide = document.createElement('div'); wide.style.cssText = 'width:1180px;height:780px'; document.querySelector('main').append(wide);
      window.editor = mountAgenticFlowEditor(wide, { api, orgId: org, flowId: 'proposal_generate', host, toast: (m) => window.toasts.push(m) });
      const narrow = document.createElement('div'); narrow.style.cssText = 'width:420px'; narrow.id = 'narrow'; document.querySelector('main').append(narrow);
      mountAgenticFlowEditor(narrow, { api, orgId: org, flowId: 'proposal_generate', host });
    }, ORG);
    const wide = tab.locator('main > div').first();
    await wide.locator('[data-af-path="agent.instructions"]').waitFor();

    // Wide: the conversation beside the tabs (no Chat tab), its intro and suggested replies; it watches its own topic.
    assert.equal(await wide.locator('.fm-dc-af-chatcol').isVisible(), true);
    assert.equal(await wide.locator('[data-af-tab="chat"]').count(), 0);
    await wide.locator('.fm-dc-afc-msg.is-assistant strong', { hasText: 'Generate Proposal' }).waitFor();
    assert.equal(await wide.locator('[data-afc-reply]').innerText(), 'What does it do first?');
    assert.deepEqual(await tab.evaluate(() => [window.__rt.orgId, window.__rt.prefix]), [ORG, 'flows.agentic-editor.proposal_generate']);
    // Narrow: the chat is its own tab, open first.
    const narrow = tab.locator('#narrow');
    await narrow.locator('[data-af-tab="chat"][aria-pressed="true"]').waitFor();
    assert.equal(await narrow.locator('.fm-dc-af-chatcol').isVisible(), true);
    assert.equal(await narrow.locator('[data-af-pane]').isVisible(), false);

    // A change: the step shows while it runs, the editor reloads at the save and tells the workspace, then the reply.
    await wide.locator('[data-afc-input]').fill('Shorten the instructions');
    await wide.locator('[data-afc-input]').press('Enter');
    await wide.locator('.fm-dc-afc-msg.is-assistant', { hasText: 'I shortened the instructions.' }).waitFor();
    const sent = calls.find((call) => call.path.endsWith('/threads/thr_1/messages'));
    assert.deepEqual(sent.body, { message: 'Shorten the instructions' });
    assert.equal(await tab.evaluate(() => window.reloads.length), 1, 'the workspace hears of the save once (stream and reply)');
    assert.equal(await tab.evaluate(() => window.reloads[0].agent.instructions), 'Shorter instructions.');
    assert.match(await wide.locator('.fm-dc-afc-saved').innerText(), /Saved this organization's copy \(v2\): Shorter instructions/);
    assert.match(await wide.locator('.fm-dc-intro').innerText(), /v2/);
    assert.ok((await tab.evaluate(() => window.toasts)).some((message) => /Shorter instructions/.test(message)));

    // Beginning: the opening, what it opens on, what it ensures (answered here), the prompt; Restart restarts the workspace.
    await wide.locator('[data-af-tab="beginning"]').click();
    await wide.locator('.fm-dc-af-prompt').waitFor();
    assert.ok(calls.some((call) => call.path === `${agentic}/beginning?document_id=doc_1`));
    const beginning = await wide.locator('[data-af-pane]').innerText();
    assert.match(beginning, /I pulled in the measurements/);
    assert.match(beginning, /What kind of company are you\?\s*company\.type · ensured\s*answered/);
    assert.equal(await wide.locator('[data-af-path="agent.open"]').inputValue(), 'measurements');
    await wide.locator('[data-af-lines="agent.ensure"]').fill('company.type');
    await wide.locator('[data-af-pane] [data-af-restart]').click();
    await tab.waitForFunction(() => window.restarts === 1);

    // A manual save from the editor is marked as an in-app tweak, with its note.
    await wide.locator('[data-af-note]').fill('Ensure the company type');
    await wide.locator('[data-af-save-org]').click();
    await tab.waitForFunction(() => window.reloads.length === 2);
    const put = calls.filter((call) => call.method === 'PUT').at(-1);
    assert.deepEqual(put.body.definition.agent.ensure, ['company.type']);
    assert.deepEqual(put.body.definition.metadata.in_app_tweaks.map((tweak) => [tweak.via, tweak.note, tweak.saved_to]), [['editor', 'Ensure the company type', 'organization']]);
    await wide.locator('[data-af-tab="code"]').click();
    assert.match(await wide.locator('[data-af-pane]').innerText(), /Tweaks made in the app\s*Ensure the company type/i);
    if (SHOTS) await tab.screenshot({ path: `${SHOTS}/6-chat.png` });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
