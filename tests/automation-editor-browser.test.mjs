// The automation editor (docs/architecture/automation-editor.md) in Chromium: the real editor, the real flow player
// (libraries/flows/agentic.js), the real assistant library and the real CRM automation model and marks, against stubbed
// routes (scope templates, instances preview, inventory, rules, the flow and its conversation) and a stub assistant
// server. Covers: create in the conversation with the agent on, a preset, an agent-filled draft (the model stubbed),
// the push question answered No and Yes, editing an existing automation, read-only, the form alone without the agent,
// and the phone's bottom tray. Set AUTOMATION_EDITOR_SCREENSHOTS to a folder to keep screenshots.
// node --test tests/automation-editor-browser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const ORIGIN = 'http://fm.test';
const SHOTS = process.env.AUTOMATION_EDITOR_SCREENSHOTS || '';
const FLOW_ENTRY = JSON.parse(await readFile(new URL('../public/v1/tests/fixtures/automation-edit-flow.json', import.meta.url), 'utf8'));
const FLOW = { id: 'automation_edit', version: 1, name: FLOW_ENTRY.definition.name, agent: FLOW_ENTRY.definition.agent, steps: FLOW_ENTRY.definition.steps.map((s) => ({ id: s.id, title: s.title })) };
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

const existing = { id: 'auto_appointment_x1', title: 'Reminder text', description: 'Texts a reminder.', terminology_key: 'work.task', actionable: false, show_in_todo_list: false,
  metadata: { background: true, crm_automation: { id: 'x1', all_stages: false } }, external_triggers: [],
  sequence: { enabled: true, steps: [{ id: 's1', actions: [{ id: 'a1', automation: 'communications.sendSms.v1', input: { to: '{{project.contacts.0.phone}}', text: 'See you soon' } }] }] } };
const TEMPLATE = () => ({ id: 'tpl_sales', name: 'Sales', version: 4, enabled: true, category_ids: ['sales'], definition: { category_ids: ['sales'], work_plan: { root_nodes: [{ id: 'sales', title: 'Sales', children: [
  { id: 'new', title: 'New', terminology_key: 'work.stage', children: [] },
  { id: 'appointment', title: 'Appointment', terminology_key: 'work.stage', children: [structuredClone(existing)] },
  { id: 'proposal', title: 'Proposal', terminology_key: 'work.stage', children: [] }
] }] } } });
const ENTRY = { ref: 'A-X1', source: 'scope_sequence', title: 'Reminder text', description: 'Texts a reminder.', description_source: 'description', revision: 4, enabled: true,
  words: { when: 'When a lead enters Appointment', then: ['Text the customer “See you soon”'], summary: '' }, trigger: { kind: 'sequence' }, topic: 'messages',
  group: { id: 'pipeline:tpl_sales', kind: 'pipeline', label: 'Sales', stage_id: 'appointment', stage_title: 'Appointment' },
  edit: { where: 'crm_automation', template_id: 'tpl_sales', node_id: 'auto_appointment_x1', crm_automation_id: 'x1' } };

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#f0f2f5}</style>
<script>
  window.Portal = { appFlags: { current: () => ({}), has: () => true } };
  window.__APP = { orgId: 'org_test' };
  window.__saved = []; window.__sent = []; window.__replies = [];
  const req = async (url, options = {}) => {
    const res = await fetch(url, { method: options.method || 'GET', headers: { 'content-type': 'application/json' }, body: options.body ? JSON.stringify(options.body) : undefined });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { const error = new Error(body.message || body.error || 'failed'); error.status = res.status; error.data = body; throw error; }
    return body;
  };
  const scopes = (org, branch, rest = '') => location.origin + '/v1/scopes/organizations/' + org + '/branches/' + (branch || 'default') + '/templates' + rest;
  window.PlatformAPI = { request: req, scopes: { list: (org, branch) => req(scopes(org, branch, '?include_disabled=1')), save: (org, branch, id, body) => req(scopes(org, branch, '/' + id), { method: 'PUT', body }) } };
  const THREAD = { id: 'thr_ae', title: 'New automation' };
  window.__messages = [{ id: 'o1', role: 'assistant', content: ${JSON.stringify(FLOW_ENTRY.definition.agent.opening[0].content)}, data: { source: 'agentic_flow_opening', flow_id: 'automation_edit', suggested_replies: ['Text new leads right away'], renders: [{ type: 'agentic_widget', widget: 'automation', inline: true }] } }];
  window.AssistantAPI = {
    context: async () => ({ main_thread: null, threads: [], agents: [], dashboard: [] }),
    thread: async () => ({ thread: THREAD, messages: JSON.parse(JSON.stringify(window.__messages)) }),
    send: async (org, thread, body) => {
      window.__sent.push(body);
      const reply = window.__replies.shift() || { id: 'r' + window.__sent.length, role: 'assistant', content: 'Okay.', data: {} };
      window.__messages.push({ id: 'u' + window.__sent.length, role: 'user', content: body.message, data: {} }, reply);
      return { assistant_message: reply, thread: THREAD };
    }
  };
</script>
<script src="/libraries/doc-markdown/firstmate-markdown.js"></script>
<script src="/libraries/platform-assistant/platform-assistant.js"></script>
<script src="/libraries/automation-editor/automation-editor.js"></script>
</head><body></body></html>`;

function server({ instances = 3, inventory = 200, conversation = 200 } = {}){
  let template = TEMPLATE();
  const log = { puts: [], patches: [], conversations: [] };
  const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  return {
    log,
    handle(request){
      const url = new URL(request.url()), p = url.pathname, method = request.method();
      if (p === '/v1/flows/organizations/org_test/agentic/automation_edit/conversation') { log.conversations.push(request.postDataJSON()); return conversation === 200 ? json(200, { ok: true, thread: { id: 'thr_ae', title: 'New automation' }, flow: FLOW }) : json(conversation, { error: 'not_found' }); }
      if (p === '/v1/flows/organizations/org_test/flows/automation_edit') return json(200, { ok: true, flow: { id: 'automation_edit', definition: FLOW_ENTRY.definition } });
      if (p === '/v1/scopes/organizations/org_test/branches/default/templates') return json(200, { templates: [template] });
      if (p === '/v1/scopes/organizations/org_test/branches/default/templates/tpl_sales' && method === 'PUT') {
        const body = request.postDataJSON(); log.puts.push(body);
        const { apply_to_instances, expected_version, ...definition } = body;
        template = { ...template, version: template.version + 1, definition };
        return json(200, { ok: true, template, ...(apply_to_instances === 'open' ? { instances: { updated: instances } } : {}) });
      }
      if (p === '/v1/scopes/organizations/org_test/branches/default/templates/tpl_sales/instances') return json(200, { ok: true, open_instances: instances, needing_update: 1, instances: Array.from({ length: instances }, (_, i) => ({ plan_id: 'p' + i, title: 'Lead ' + (i + 1) })) });
      if (p === '/v1/work/organizations/org_test/branches/default/automation-rules') return json(200, { rules: [], revision: 1 });
      if (p === '/v1/automations/organizations/org_test/inventory/A-X1') return inventory === 200 ? json(200, { entry: ENTRY }) : json(inventory, { error: 'automations_denied' });
      if (p === '/v1/automations/organizations/org_test/inventory') {
        // As on a pipeline that is switched off: its automations are inactive, listed only with include_inactive.
        if (url.searchParams.get('include_inactive') !== '1') return json(200, { entries: [] });
        const marks = JSON.stringify(template.definition || {}).match(/"crm_automation":\{"id":"([^"]+)"/g) || [];
        return json(200, { entries: marks.map((m, i) => ({ ...ENTRY, ref: 'A-NEW' + (i + 1), enabled: false, edit: { ...ENTRY.edit, crm_automation_id: m.match(/"id":"([^"]+)"/)[1] } })) });
      }
      return json(404, { error: 'not_found' });
    }
  };
}

async function withPage(viewport, run, options = {}){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const api = server(options);
  try {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: options.motion ? 'no-preference' : 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      // A slow conversation (the fast open test): the route answers late, as creating one does on dev.
      if (options.slowConversation && url.pathname.endsWith('/conversation')) await new Promise((resolve) => setTimeout(resolve, options.slowConversation));
      if (url.pathname.startsWith('/v1/')) return route.fulfill(api.handle(route.request()));
      try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto(`${ORIGIN}/`);
    await run(page, api);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
const shot = async (page, name) => { if (!SHOTS) return; await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const openNew = (page, extra = {}) => page.evaluate((extra) => { window.__onSaved = []; window.__editor = window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { scope_template_id: 'tpl_sales', stage_id: 'proposal' }, onSaved: (r) => window.__onSaved.push(r), ...extra }); }, extra);
const form = ".fmaf .fmae";
const send = async (page, value) => { const box = page.locator('.fma-ws-compose textarea, .fma-ws-compose input').first(); await box.click(); await box.fill(value); await page.keyboard.press('Enter'); };
const savedNode = (body, id) => body.work_plan.root_nodes[0].children.flatMap((stage) => stage.children.map((child) => ({ stage: stage.id, child }))).find((entry) => entry.child.metadata?.crm_automation?.id === id);

test('create with the agent on: the form beside the conversation, a preset fills it, the agent fills it, and saving asks about existing leads (No)', async () => {
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    await openNew(page);
    await page.waitForSelector(`${form} [data-ae-summary]`);
    assert.deepEqual(api.log.conversations[0].automation_key.split('.').slice(0, 3), ['new', 'tpl_sales', 'proposal'], 'a new automation gets a conversation of its own');
    // A desktop: the form beside the conversation, shown from the start.
    assert.equal(await page.locator('[data-ae-layout=side] .fmaf:not(.is-inchat):not(.is-phone)').count(), 1);
    assert.match(await page.locator(`${form} [data-ae-where]`).innerText(), /In/);
    assert.equal(await page.locator(`${form} [data-ae-summary] .fam-marks .fam-mark`).count(), 2, 'trigger and action icons');
    assert.ok(await page.locator(`${form} [data-ae-preset]`).count() >= 3, 'preset automations');
    assert.ok(await page.locator(`${form} [data-ae-trigger="enter"]`).count(), 'preset triggers');
    await shot(page, 'desktop-new');
    // A preset.
    await page.click(`${form} [data-ae-preset="follow_up_cadence"]`);
    assert.equal(await page.inputValue(`${form} [data-ae-title]`), 'Follow up until they reply');
    assert.equal(await page.locator(`${form} [data-ae-step]`).count(), 3);
    assert.equal(await page.isChecked(`${form} [data-ae-reply]`), true);
    // The agent (its model stubbed): a reply carrying the draft render fills the form.
    await page.evaluate(() => window.__replies.push({ id: 'r1', role: 'assistant', content: 'I set it to text them the next morning.', data: { renders: [
      { type: 'automation_draft', note: 'I assumed a text.', draft: { title: 'Next day text', description: 'Texts the customer a day after the proposal stage starts.', trigger: 'wait', steps: [{ wait: { value: 1, unit: 'days' }, actions: [{ type: 'text', text: 'Hi {{contact.first_name}}, any questions about the proposal?' }] }] } },
      { type: 'agentic_widget', widget: 'automation', inline: true }] } }));
    await send(page, 'text them a day later asking if they have questions');
    await page.waitForFunction(() => document.querySelector('.fmaf .fmae [data-ae-title]')?.value === 'Next day text');
    const sent = await page.evaluate(() => window.__sent[0]);
    assert.equal(sent.ui_context.ae_mode, 'new');
    assert.equal(sent.ui_context.ae_template_id, 'tpl_sales');
    assert.equal(sent.ui_context.ae_stage_id, 'proposal');
    assert.ok(sent.ui_context.ae_draft.length <= 200);
    assert.equal(await page.locator(`${form} [data-ae-step]`).count(), 1);
    assert.equal(await page.inputValue(`${form} [data-ae-wait="0"]`), '1');
    assert.match(await page.locator(`${form} [data-ae-note]`).innerText(), /assumed a text/);
    await shot(page, 'desktop-agent-filled');
    // Save: asks first; No is the default.
    await page.click(`${form} [data-ae-save]`);
    await page.waitForSelector(`${form} [data-ae-ask]`);
    assert.match(await page.locator(`${form} [data-ae-ask] h4`).innerText(), /3 leads already in this pipeline/);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.aePush), 'no', 'No has the focus');
    await shot(page, 'desktop-push-question');
    await page.click(`${form} [data-ae-push="no"]`);
    await page.waitForSelector(`${form} [data-ae-saved]`);
    assert.equal(api.log.puts.length, 1);
    assert.equal(api.log.puts[0].apply_to_instances, undefined, 'No: not pushed');
    assert.equal(api.log.puts[0].expected_version, 4);
    const saved = savedNode(api.log.puts[0], api.log.puts[0].work_plan.root_nodes[0].children[2].children[0].metadata.crm_automation.id);
    assert.equal(saved.stage, 'proposal');
    assert.equal(saved.child.title, 'Next day text');
    assert.equal(saved.child.description, 'Texts the customer a day after the proposal stage starts.');
    assert.deepEqual(saved.child.sequence.steps[0].wait, { days: 1 });
    assert.equal(saved.child.sequence.steps[0].actions[0].automation, 'communications.sendSms.v1');
    assert.ok(savedNode(api.log.puts[0], 'x1'), 'the other automation is kept');
    const result = await page.evaluate(() => window.__onSaved[0]);
    assert.equal(result.pushed, false);
    assert.equal(result.template_id, 'tpl_sales');
    assert.equal(result.stage_id, 'proposal');
    assert.match(result.ref, /^A-NEW\d$/, 'the saved automation is found in the inventory, inactive or not');
    // The person says it in the conversation, so the agent knows.
    await page.waitForFunction(() => window.__sent.some((body) => /saved it/i.test(body.message)));
  });
});

test('push to existing leads: Yes sends apply_to_instances open', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await openNew(page);
    await page.waitForSelector(`${form} [data-ae-preset]`);
    await page.click(`${form} [data-ae-preset="welcome_text"]`);
    await page.click(`${form} [data-ae-save]`);
    await page.waitForSelector(`${form} [data-ae-push-list] li`);
    await page.click(`${form} [data-ae-push="yes"]`);
    await page.waitForSelector(`${form} [data-ae-saved]`);
    assert.equal(api.log.puts[0].apply_to_instances, 'open');
    const result = await page.evaluate(() => window.__onSaved[0]);
    assert.equal(result.pushed, true);
    assert.equal(result.updated, 3);
  });
});

test('no open leads: it saves without asking', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await openNew(page, { agent: false });
    await page.waitForSelector('.fmae-solo .fmae [data-ae-preset]');
    await page.click('.fmae [data-ae-preset="call_list_now"]');
    await page.click('.fmae [data-ae-save]');
    await page.waitForSelector('.fmae [data-ae-saved]');
    assert.equal(api.log.puts.length, 1);
    assert.equal(api.log.puts[0].apply_to_instances, undefined);
  }, { instances: 0 });
});

test('edit an existing automation by ref: the saved one is drawn, changed and saved in place', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await page.evaluate((entry) => { window.__editor = window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { ref: 'A-X1' }, entry }); }, ENTRY);
    await page.waitForSelector(`${form} [data-ae-title]`);
    assert.equal(api.log.conversations[0].automation_key, 'A-X1', 'the person\'s conversation about that automation');
    assert.equal(await page.inputValue(`${form} [data-ae-title]`), 'Reminder text');
    assert.equal(await page.inputValue(`${form} textarea[data-ae-field="0.0.text"]`), 'See you soon');
    assert.equal(await page.locator(`${form} [data-ae-preset]`).count(), 0, 'presets are for new ones');
    await page.fill(`${form} textarea[data-ae-field="0.0.text"]`, 'See you tomorrow');
    await page.click(`${form} [data-ae-save]`);
    await page.click(`${form} [data-ae-push="no"]`);
    await page.waitForSelector(`${form} [data-ae-saved]`);
    const saved = savedNode(api.log.puts[0], 'x1');
    assert.equal(saved.stage, 'appointment');
    assert.equal(saved.child.id, 'auto_appointment_x1');
    assert.equal(saved.child.sequence.steps[0].actions[0].input.text, 'See you tomorrow');
    assert.equal(saved.child.sequence.steps[0].actions[0].input.to, '{{project.contacts.0.phone}}', 'what the form does not edit is kept');
    assert.equal(api.log.puts[0].work_plan.root_nodes[0].children.flatMap((s) => s.children).length, 1, 'changed in place, not copied');
  });
});

test('read only is what the server says: a host\'s readOnly never locks out someone who may change it (an Overview with edit mode off)', async () => {
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    await page.evaluate((entry) => { window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { ref: 'A-X1' }, entry, readOnly: true }); }, ENTRY);
    await page.waitForSelector(`${form} [data-ae-title]`);
    assert.equal(await page.locator(`${form} [data-ae-readonly]`).count(), 0);
    assert.equal(await page.locator(`${form} [data-ae-save]`).count(), 1, 'editable');
    assert.equal(api.log.conversations.length, 1, 'with the agent');
  });
});

test('read only: without company settings access it is the same window with the agent, the form locked, nothing filled', async () => {
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    // The server's opening for someone who may only look (automations/editor.ts): questions, no presets.
    await page.evaluate((entry) => {
      window.Portal.permissions = { view_projects: true };
      window.__messages = [{ id: 'o1', role: 'assistant', content: 'You can look at this automation here; changing it needs company settings access. Ask me anything about it.', data: { source: 'agentic_flow_opening', flow_id: 'automation_edit', suggested_replies: ['When does this run?', 'Who does it affect?', 'What does it send?'], renders: [{ type: 'agentic_widget', widget: 'automation', inline: true }] } }];
      window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { ref: 'A-X1' }, entry: { ...entry, when: entry.words.when, then: entry.words.then, phase: 'enter' } });
    }, ENTRY);
    await page.waitForSelector(`[data-ae-layout=side] ${form} [data-ae-readonly]`);
    await page.waitForFunction(() => /Ask me anything about it/.test(document.querySelector('.fmaf')?.innerText || ''));
    const chat = await page.locator('.fmaf').innerText();
    assert.doesNotMatch(chat, /Tell me what should happen|Text new leads right away/, 'no create opening or presets, not even for a moment');
    assert.match(chat, /When does this run\?/);
    assert.equal(await page.locator('[data-fmaf-edit-agent]').isVisible(), false, 'Edit agent is for whoever may edit agents');
    assert.equal(api.log.conversations.length, 1, 'the agent, to explain it');
    assert.match(await page.locator(`${form} [data-ae-summary]`).innerText(), /See you soon/);
    assert.equal(await page.locator(`${form} input, ${form} textarea, ${form} select, ${form} [data-ae-save]`).count(), 0);
    await shot(page, 'desktop-read-only');
  }, { inventory: 403 });
  // Without the agent (no flow, no access to it): the form alone, as tall as it is, never a near-empty window.
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    await page.evaluate((entry) => { window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { ref: 'A-X1' }, entry: { ...entry, when: entry.words.when, then: entry.words.then, phase: 'enter' }, agent: false }); }, ENTRY);
    await page.waitForSelector('.fmae-solo [data-ae-readonly]');
    const sheet = await page.locator('.fmae-sheet').boundingBox(), solo = await page.locator('.fmae-solo').boundingBox();
    assert.ok(sheet.height < 360 && Math.abs(sheet.height - solo.height) <= 4, `sized to its content, got ${sheet.height} for ${solo.height}`);
    assert.ok(sheet.width <= 641, `a narrow window, got ${sheet.width}`);
    assert.equal(api.log.conversations.length, 0);
    await shot(page, 'desktop-read-only-alone');
  }, { inventory: 403 });
});

test('without the agent (no flow here) the same form opens alone', async () => {
  await withPage({ width: 1280, height: 860 }, async (page) => {
    await openNew(page);
    await page.waitForSelector('.fmae-solo .fmae [data-ae-summary]');
    assert.equal(await page.locator('.fmaf').count(), 0);
    await page.click('.fmae-solo [data-ae-close]');
    assert.equal(await page.locator('[data-fmae-overlay]').count(), 0);
  }, { conversation: 404 });
});

test('a phone: a bottom tray, the form in the chat, and a layout switch keeps what was typed', async () => {
  await withPage({ width: 390, height: 844 }, async (page) => {
    await openNew(page);
    await page.waitForSelector(`${form} [data-ae-summary]`);
    await page.waitForSelector('.fmae-overlay.is-open');
    const box = await page.locator('.fmae-sheet').boundingBox();
    assert.equal(Math.round(box.x), 0);
    assert.equal(Math.round(box.width), 390);
    assert.ok(Math.abs(box.y + box.height - 844) <= 1, 'rises from the bottom');
    assert.ok(box.height < 844, 'a tray, not the whole screen');
    assert.equal(await page.locator('.fmae-grab').isVisible(), true);
    assert.equal(await page.locator('.fmaf.is-phone').count(), 1);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert.ok(wide, 'no sideways scroll');
    // GP-671: the header has its title (a hidden line break once squeezed it to nothing), and the opening rests at the
    // very top with no top fade, the scrollbar on the right (no right-to-left scroller on one column).
    const head = await page.evaluate(() => {
      const title = document.querySelector('.fmaf.is-phone [data-fmaf-title]'), msgs = document.querySelector('.fmaf.is-phone .fma-msgs');
      return { text: title?.textContent || '', width: title?.getBoundingClientRect().width || 0, scrollTop: msgs?.scrollTop, fade: msgs?.style.getPropertyValue('--fma-fade-top') || '0px', direction: msgs && getComputedStyle(msgs).direction };
    });
    assert.ok(head.text && head.width > 40, `the title shows (${JSON.stringify(head)})`);
    assert.equal(head.scrollTop, 0, 'the opening rests at the top');
    assert.equal(head.fade, '0px', 'no top fade over nothing');
    assert.equal(head.direction, 'ltr');
    await shot(page, 'phone-tray');
    // Typed on the phone, then the screen gets wide: the same form moves beside the conversation, with what was typed.
    await page.fill(`${form} [data-ae-title]`, 'Typed on a phone');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('[data-ae-layout=side] .fmaf:not(.is-phone) .fmae [data-ae-summary]');
    assert.equal(await page.locator(`${form} [data-ae-title]`).inputValue(), 'Typed on a phone');
    const desk = await page.locator('.fmae-sheet').boundingBox();
    assert.ok(desk.width > 1100 && desk.y > 0, 'a wide window on a desktop');
    // And narrow again: back in the conversation, still with it.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector('[data-ae-layout=chat] .fmaf.is-phone .fmae [data-ae-summary]');
    assert.equal(await page.locator(`${form} [data-ae-title]`).inputValue(), 'Typed on a phone');
  });
});

for (const [width, height] of [[1440, 900], [1920, 1080]]) {
  test(`a desktop ${width}x${height}: a wide window, the conversation on one side and the form on the other`, async () => {
    await withPage({ width, height }, async (page) => {
      await openNew(page);
      await page.waitForSelector('[data-ae-layout=side] .fmaf:not(.is-phone):not(.is-inchat) .fmae [data-ae-summary]');
      const sheet = await page.locator('.fmae-sheet').boundingBox();
      assert.ok(Math.abs(sheet.width - Math.min(1200, width * 0.92)) <= 2, `min(1200px, 92vw) wide, got ${sheet.width}`);
      assert.ok(Math.abs(sheet.height - Math.min(height * 0.86, height - 48)) <= 2, `86vh tall, got ${sheet.height}`);
      const formBox = await page.locator(form).boundingBox();
      const compose = await page.locator('.fmaf .fma-ws-compose').first().boundingBox();
      assert.ok(compose && formBox, 'both drawn');
      const sideBySide = formBox.x >= compose.x + compose.width - 1 || compose.x >= formBox.x + formBox.width - 1;
      assert.ok(sideBySide, `the form beside the conversation (form x ${formBox.x}, compose x ${compose.x} w ${compose.width})`);
      assert.equal(await page.locator('.fmaf .fma-msgs .fmae').count(), 0, 'not in the conversation');
      await shot(page, `desktop-${width}`);
    });
  });
}

test('fast open: opened again in the page, the opening line (with its sound, no typing) and the form come with the window; the conversation loads behind', async () => {
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    await page.evaluate(() => {
      window.__tones = 0;
      const param = () => ({ setValueAtTime(){}, exponentialRampToValueAtTime(){} });
      window.AudioContext = class { constructor(){ this.state = 'running'; this.currentTime = 0; this.destination = {}; } resume(){ return Promise.resolve(); }
        createOscillator(){ window.__tones++; return { type: '', frequency: param(), connect(){}, start(){}, stop(){} }; } createGain(){ return { gain: param(), connect(){} }; } };
    });
    // The first open in the page reads the flow (as preload() would); the next ones draw from it.
    await openNew(page);
    await page.waitForSelector(`${form} [data-ae-summary]`);
    await page.evaluate(() => window.__editor.close());
    await page.waitForFunction(() => !document.querySelector('[data-fmae-overlay]'));
    const tonesBefore = await page.evaluate(() => window.__tones);
    const timing = await page.evaluate(() => new Promise((resolve) => {
      const t0 = performance.now();
      window.__editor = window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { scope_template_id: 'tpl_sales', stage_id: 'proposal' } });
      const seen = {};
      const tick = () => {
        const now = performance.now() - t0;
        const line = [...document.querySelectorAll('.fmae-overlay .fma-msg.assistant')].find((m) => m.textContent.includes('Tell me what should happen'));
        if (line && seen.line == null) seen.line = now;
        if (document.querySelector('.fmae-overlay .fmaf .fmae [data-ae-summary]') && seen.form == null) seen.form = now;
        if (document.querySelector('.fmae-overlay .fma-typing')) seen.typing = true;
        if ((seen.line != null && seen.form != null) || now > 3000) resolve(seen); else requestAnimationFrame(tick);
      };
      tick();
    }));
    assert.ok(timing.line != null && timing.line < 150, `the opening line at once, got ${timing.line} ms`);
    assert.ok(timing.form != null && timing.form < 150, `the form at once, got ${timing.form} ms`);
    assert.ok(!timing.typing, 'no typing bubble');
    assert.ok(await page.evaluate(() => window.__tones) > tonesBefore, 'the message sound plays');
    // Written before the (slow) conversation has loaded, it goes into that conversation.
    await send(page, 'Text them the next day');
    await page.waitForFunction(() => window.__sent.length === 1, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.fmae-overlay .fma-msg.assistant').length >= 1), true);
    assert.equal(api.log.conversations.length, 2, 'each open asks for its own conversation once (no question first)');
  }, { motion: true, slowConversation: 900 });
});

// ---- Compact mode and lead routing ---------------------------------------------------------------------------------
const INSURANCE = { id: 'tpl_insurance', name: 'Insurance claim', version: 1, enabled: true, category_ids: ['sales'], definition: { category_ids: ['sales'], work_plan: { root_nodes: [{ id: 'claim', title: 'Insurance claim', children: [
  { id: 'inspection', title: 'Inspection', terminology_key: 'work.stage', children: [] },
  { id: 'adjuster', title: 'Adjuster', terminology_key: 'work.stage', children: [] }
] }] } } };
// As crm/source-routing.ts answers (docs/architecture/crm-overview.md, "Routing by source").
const ROUTE_FIELDS = [
  { key: 'form_submission.answers.roof_age', label: 'Roof age', type: 'number', group: 'form', unit: 'years', samples: [25, 12] },
  { key: 'form_submission.answers.insurance_claim', label: 'Insurance claim', type: 'boolean', group: 'form', samples: [true] },
  { key: 'lead_source.kind', label: 'Source kind', type: 'select', group: 'lead_source', options: [{ value: 'web_form', label: 'Web form' }, { value: 'call', label: 'Call' }], samples: ['web_form'] },
  { key: 'tags', label: 'Tags', type: 'text', group: 'tags', samples: [] }
];
const ORG_DEFAULT = { from: 'organization', shared: true, then: { entry: 'scope', template_id: 'tpl_sales', stage_id: 'appointment', template_name: 'Sales', stage_title: 'Appointment' } };
const ROUTING = (extra = {}) => ({ source: { id: 'src_free', label: 'Free inspection web form', channel: 'web' }, revision: 7, routing_on: true, trigger: { event: 'lead.received' }, branches: [], default: ORG_DEFAULT, unsupported: ['assignee', 'tags'], ...extra });
const SHARED_STORM = { rule_id: 'storm', title: 'Storm leads', enabled: true, when: { match: 'all', rules: [{ field: 'tags', operator: 'contains', value: 'storm' }] }, then: { entry: 'scope', template_id: 'tpl_insurance', stage_id: 'adjuster' }, shared: true, other_sources: [{ id: 'src_ads', label: 'Facebook ads' }, { id: 'src_calls', label: 'Calls' }] };
// The routing routes, on top of the editor's own stub server: shared rules need split, the revision must match.
async function routingPage(viewport, run, { routing = ROUTING(), get = 200 } = {}){
  const log = { puts: [] };
  let current = routing;
  await withPage(viewport, async (page, api) => {
    await page.route('**/v1/crm/organizations/org_test/sources/src_free/**', async (route) => {
      const request = route.request(), url = new URL(request.url());
      const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname.endsWith('/fields')) return json(200, { ok: true, source: current.source, recent_leads: 25, fields: ROUTE_FIELDS, tags: [{ tag: 'storm', count: 4 }, { tag: 'hail', count: 2 }] });
      if (request.method() === 'PUT') {
        const body = request.postDataJSON(); log.puts.push(body);
        if (body.expected_revision !== current.revision) return json(409, { ok: false, error: 'routing_changed', message: 'Lead routing changed since it was read. Reload it.', details: { revision: current.revision } });
        for (const shared of current.branches.filter((b) => b.shared || b.server_shared)) {
          const sent = body.branches.find((b) => b.rule_id === shared.rule_id);
          const same = sent && JSON.stringify({ e: sent.enabled, w: sent.when, t: { entry: sent.then.entry, template_id: sent.then.template_id, stage_id: sent.then.stage_id || '' } }) === JSON.stringify({ e: shared.enabled, w: shared.when, t: { entry: shared.then.entry, template_id: shared.then.template_id, stage_id: shared.then.stage_id || '' } });
          if (!same && !body.split) return json(409, { ok: false, error: 'routing_rule_shared', message: 'It also routes other sources.', details: { rule_id: shared.rule_id } });
        }
        current = { ...current, revision: current.revision + 1,
          branches: body.branches.map((b, i) => ({ ...b, rule_id: b.rule_id && !(body.split && (current.branches.find((o) => o.rule_id === b.rule_id)?.shared || current.branches.find((o) => o.rule_id === b.rule_id)?.server_shared)) ? b.rule_id : `src_free_${i + 1}`, shared: false })),
          default: body.default ? { from: 'source', rule_id: 'src_free_default', then: body.default.then } : current.default };
        return json(200, { ok: true, routing: current });
      }
      return get === 200 ? json(200, { ok: true, routing: current }) : json(get, { ok: false, error: 'denied' });
    });
    await page.route((url) => url.pathname === '/v1/scopes/organizations/org_test/branches/default/templates', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ templates: [TEMPLATE(), INSURANCE] }) }));
    await run(page, api, log);
  });
}
const mountRouting = (page, extra = {}) => page.evaluate((extra) => {
  const host = document.createElement('div'); host.id = 'popover'; host.style.cssText = 'width:400px;margin:20px;padding:14px;background:#fff;border-radius:12px';
  document.body.appendChild(host);
  window.__onSaved = [];
  window.__view = window.FirstMateAutomationEditor.mount(host, { organizationId: 'org_test', compact: true, agent: false, target: { source_id: 'src_free' }, onSaved: (r) => window.__onSaved.push(r), ...extra });
}, extra);
const summaryText = (page) => page.locator('#popover [data-ae-summary]').innerText().then((t) => t.replace(/\n+/g, '\n').trim());

test('compact: the form alone in a popover (summary, icons, fields; no chat, no window), and the page\'s assistant fills it', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await page.evaluate(() => {
      // The page's assistant: what the form tells it, and a reply with a draft.
      window.__ctx = {}; window.__turns = [];
      window.PlatformAssistant.provideContext = (key, read) => { window.__ctx[key] = read; return () => { delete window.__ctx[key]; }; };
      window.PlatformAssistant.watchTurns = (listener) => { window.__turns.push(listener); return () => { window.__turns = window.__turns.filter((l) => l !== listener); }; };
      const host = document.createElement('div'); host.id = 'popover'; host.style.cssText = 'width:380px;margin:20px;padding:12px;background:#fff';
      document.body.appendChild(host);
      window.__view = window.FirstMateAutomationEditor.mount(host, { organizationId: 'org_test', compact: true, agent: false, target: { scope_template_id: 'tpl_sales', stage_id: 'proposal' } });
    });
    await page.waitForSelector('#popover .fmae.is-compact [data-ae-summary]');
    assert.equal(await page.locator('.fmaf, .fmae-overlay, .fma-ws-compose, [data-ae-presets], .fmae-solo-head').count(), 0, 'no chat, no window, no presets');
    assert.ok(await page.locator('#popover [data-ae-summary] .fam-marks, #popover [data-ae-summary] i').count() > 0, 'icons');
    assert.ok((await page.locator('#popover .fmae').boundingBox()).width <= 380);
    await page.fill('#popover [data-ae-title]', 'Proposal nudge');
    assert.match(await page.locator('#popover [data-ae-summary]').innerText(), /Proposal nudge/, 'the change shows live');
    const ctx = await page.evaluate(() => window.__ctx.automation_editor?.());
    assert.equal(ctx.ae_compact, true);
    assert.equal(ctx.ae_mode, 'new');
    assert.match(ctx.ae_draft, /Proposal nudge/);
    await page.evaluate(() => window.__turns.forEach((l) => l('done', { data: { renders: [{ type: 'automation_draft', draft: { title: 'Two-day text', description: 'Texts after two days.', trigger: 'wait', all_stages: false, stop_on_reply: false, stage_id: '', steps: [{ wait: { value: 2, unit: 'days' }, actions: [{ type: 'text', text: 'Any questions about the proposal?' }] }] } }] } })));
    await page.waitForFunction(() => document.querySelector('#popover [data-ae-title]')?.value === 'Two-day text');
    assert.equal(await page.inputValue('#popover textarea[data-ae-field="0.0.text"]'), 'Any questions about the proposal?');
    assert.equal(api.log.puts.length, 0, 'a fill saves nothing: the person presses Save');
    await shot(page, 'compact-filled');
    await page.evaluate(() => window.__view.destroy());
    assert.equal(await page.evaluate(() => Object.keys(window.__ctx).length), 0, 'gone from the assistant with the form');
  });
});

test('lead routing: the default alone, "Add a condition" with the source\'s fields as chips, the summary in plain English, saved with its revision', async () => {
  await routingPage({ width: 1280, height: 900 }, async (page, api, log) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    assert.equal(await summaryText(page), 'New leads from Free inspection web form go to Sales › Appointment.');
    // One sentence, no card repeating it: "Goes to [Sales] › [Appointment]", with "Add a condition" under it.
    assert.equal(await page.locator('#popover .fmae-summary').count(), 0, 'no summary card');
    assert.equal(await page.locator('#popover [data-ae-r-default] .fmae-word').first().innerText(), 'Goes to');
    const lineBox = await page.locator('#popover [data-ae-r-default]').boundingBox(), addBox = await page.locator('#popover [data-ae-r-branch-add]').boundingBox();
    assert.ok(addBox.y > lineBox.y, '"Add a condition" under the sentence');
    const pill = await page.locator('#popover [data-ae-r-pipeline="default"]').evaluate((n) => { const cs = getComputedStyle(n); return { h: n.getBoundingClientRect().height, r: parseFloat(cs.borderTopLeftRadius) }; });
    assert.ok(pill.h <= 26 && pill.r >= 12, `pill-shaped and low (${JSON.stringify(pill)})`);
    assert.equal(await page.locator('#popover [data-ae-r-branch]').count(), 0, 'simple: the default only');
    assert.ok(await page.locator('#popover [data-ae-r-default-shared]').count(), 'the organization\'s default, said so');
    assert.equal(await page.locator('#popover [data-ae-save]').isDisabled(), true, 'nothing to save yet');
    await shot(page, 'routing-simple');
    await page.click('#popover [data-ae-r-branch-add]');
    const chips = page.locator('#popover [data-ae-r-fields="0"] [data-ae-r-add]');
    assert.deepEqual((await chips.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['Roof age 25', 'Insurance claim', 'Source kind web_form', 'Tags storm']);
    await chips.filter({ hasText: 'Roof age' }).click();
    assert.equal(await page.inputValue('#popover [data-ae-r-op="0.0"]'), 'greater_than');
    await page.fill('#popover input[data-ae-r-value="0.0"]', '20');
    await page.selectOption('#popover [data-ae-r-pipeline="0"]', 'tpl_insurance');
    assert.equal(await page.inputValue('#popover [data-ae-r-stage="0"]'), 'inspection');
    assert.match(await summaryText(page), /New leads from Free inspection web form go to Sales › Appointment\.\nIf roof age is over 20 years, they go to Insurance claim › Inspection\./);
    assert.match(await page.locator('#popover [data-ae-r-default] .fmae-word').first().innerText(), /Otherwise goes to/);
    assert.equal(await page.locator('#popover [data-ae-r-branch="0"] .fmae-route-line .fmae-word').first().innerText(), 'When');
    assert.equal(await page.locator('#popover [data-ae-r-fields="0"]').count(), 0, 'the field chips put away once the branch is set');
    await shot(page, 'routing-condition');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-saved]');
    const put = log.puts[0];
    assert.equal(put.expected_revision, 7);
    assert.equal(put.default, null, 'the organization\'s default stays the organization\'s');
    assert.deepEqual(put.branches, [{ enabled: true, when: { match: 'all', rules: [{ field: 'form_submission.answers.roof_age', operator: 'greater_than', value: 20 }] }, then: { entry: 'scope', template_id: 'tpl_insurance', stage_id: 'inspection' } }]);
    assert.ok(!('split' in put));
    assert.equal(await page.evaluate(() => window.__onSaved.length), 1);
    assert.equal(api.log.puts.length, 0, 'nothing written to a scope template');
    // Saved again with the new revision and the rule id the server gave it; the default becomes this source's own.
    await page.fill('#popover input[data-ae-r-value="0.0"]', '25');
    await page.selectOption('#popover [data-ae-r-stage="default"]', 'new');
    await page.click('#popover [data-ae-save]');
    await page.waitForFunction(() => document.querySelector('#popover [data-ae-saved]'));
    assert.equal(log.puts[1].expected_revision, 8);
    assert.equal(log.puts[1].branches[0].rule_id, 'src_free_1');
    assert.deepEqual(log.puts[1].default, { then: { entry: 'scope', template_id: 'tpl_sales', stage_id: 'new' } });
    assert.equal(await page.locator('#popover [data-ae-r-default-shared]').count(), 0, 'its own default now');
  });
});

test('lead routing: conditions of each kind, order, an empty value stops the save, and back to the default alone', async () => {
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    await page.click('#popover [data-ae-r-branch-add]');
    await page.locator('#popover [data-ae-r-fields="0"] [data-ae-r-add]').filter({ hasText: 'Insurance claim' }).click();
    await page.locator('#popover [data-ae-r-fields="0"] [data-ae-r-add]').filter({ hasText: 'Tags' }).click();
    await page.selectOption('#popover [data-ae-r-pipeline="0"]', 'tpl_insurance');
    assert.match(await summaryText(page), /If insurance claim and tags contains storm, they go to Insurance claim › Inspection\./);
    await page.click('#popover [data-ae-r-branch-add]');
    await page.locator('#popover [data-ae-r-fields="1"] [data-ae-r-add]').filter({ hasText: 'Source kind' }).click();
    await page.selectOption('#popover [data-ae-r-value="1.0"]', 'call');
    await page.selectOption('#popover [data-ae-r-pipeline="1"]', '__unscoped');
    assert.match(await summaryText(page), /If source kind is call, they stay new leads\./i);
    await page.click('#popover [data-ae-r-up="1"]');
    assert.match(await page.locator('#popover [data-ae-r-branch="0"]').innerText(), /Source kind/);
    await page.click('#popover [data-ae-r-and="1"]');
    await page.locator('#popover [data-ae-r-fields="1"] [data-ae-r-add]').filter({ hasText: 'Roof age' }).click();
    await page.fill('#popover input[data-ae-r-value="1.2"]', '');
    await page.click('#popover [data-ae-save]');
    assert.match(await page.locator('#popover [data-ae-error]').innerText(), /Branch 2 needs a value/);
    await page.click('#popover [data-ae-r-drop="1.2"]');
    await page.click('#popover [data-ae-r-remove="1"]');
    await page.click('#popover [data-ae-r-remove="0"]');
    assert.equal(await page.locator('#popover [data-ae-r-branch]').count(), 0);
    assert.match(await page.locator('#popover [data-ae-r-branch-add]').innerText(), /Add a condition/);
  });
});

test('lead routing: changing a rule other sources share asks to split first, then saves with split', async () => {
  await routingPage({ width: 1280, height: 900 }, async (page, api, log) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-r-shared="0"]');
    assert.match(await page.locator('#popover [data-ae-r-shared="0"]').innerText(), /also routes Facebook ads, Calls/);
    assert.match(await summaryText(page), /If tags contains storm, they go to Insurance claim › Adjuster\./);
    await page.selectOption('#popover [data-ae-r-stage="0"]', 'inspection');
    await shot(page, 'routing-shared');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-r-ask]');
    assert.match(await page.locator('#popover [data-ae-r-ask]').innerText(), /its own copy of Storm leads/);
    assert.equal(log.puts.length, 0, 'asked before anything is sent');
    await shot(page, 'routing-split-ask');
    await page.click('#popover [data-ae-r-split-yes]');
    await page.waitForSelector('#popover [data-ae-saved]');
    assert.equal(log.puts[0].split, true);
    assert.equal(await page.locator('#popover [data-ae-r-shared]').count(), 0, 'its own now');
  }, { routing: ROUTING({ branches: [SHARED_STORM] }) });
});

test('lead routing: the server\'s answers (a shared rule it found, a conflict, no access) are said in words', async () => {
  // The form did not know the rule was shared: the 409 routing_rule_shared asks to split all the same.
  const unknownShared = ROUTING({ branches: [{ ...SHARED_STORM, shared: false, server_shared: true, other_sources: [] }] });
  await routingPage({ width: 1280, height: 900 }, async (page, api, log) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    await page.click('#popover [data-ae-r-remove="0"]');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-r-ask]');
    await page.click('#popover [data-ae-r-split-yes]');
    await page.waitForSelector('#popover [data-ae-saved]');
    assert.equal(log.puts.at(-1).split, true);
    assert.deepEqual(log.puts.at(-1).branches, []);
  }, { routing: unknownShared });
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    await page.route('**/v1/crm/organizations/org_test/sources/src_free/routing', (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'routing_changed', message: 'Lead routing changed since it was read. Reload it.' }) }) : route.fallback());
    await page.selectOption('#popover [data-ae-r-stage="default"]', 'new');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-error]');
    assert.match(await page.locator('#popover [data-ae-error]').innerText(), /Someone else changed lead routing/);
  });
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-readonly]');
    assert.equal(await page.locator('#popover input, #popover select, #popover [data-ae-save]').count(), 0);
  }, { get: 403 });
});

test('lead routing and the page\'s assistant: ui_context source_routing, and source_routing_draft for this source fills the form', async () => {
  await routingPage({ width: 1280, height: 900 }, async (page, api, log) => {
    await page.evaluate(() => {
      window.__ctx = {}; window.__turns = [];
      window.PlatformAssistant.provideContext = (key, read) => { window.__ctx[key] = read; return () => { delete window.__ctx[key]; }; };
      window.PlatformAssistant.watchTurns = (listener) => { window.__turns.push(listener); return () => { window.__turns = window.__turns.filter((l) => l !== listener); }; };
    });
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    const ctx = await page.evaluate(() => window.__ctx.source_routing?.());
    assert.equal(ctx.sr_source_id, 'src_free');
    assert.equal(ctx.sr_revision, 7);
    assert.match(ctx.sr_fields, /form_submission\.answers\.roof_age=Roof age/);
    assert.match(ctx.sr_default, /^tpl_sales\/appointment \(the organization's default/);
    assert.match(ctx.sr_pipelines, /tpl_insurance=Insurance claim: inspection,adjuster/);
    assert.ok(Object.values(ctx).every((v) => typeof v !== 'string' || v.length <= 200), 'short enough for ui_context');
    const draft = { branches: [{ title: 'Old roofs', when: { match: 'all', rules: [{ field: 'form_submission.answers.roof_age', operator: 'greater_than', value: 20 }] }, then: { entry: 'scope', template_id: 'tpl_insurance', stage_id: 'inspection' } }], default: null };
    // Another source's draft is not this form's.
    await page.evaluate((draft) => window.__turns.forEach((l) => l('done', { data: { renders: [{ type: 'source_routing_draft', source_id: 'src_other', draft }] } })), draft);
    assert.equal(await page.locator('#popover [data-ae-r-branch]').count(), 0);
    await page.evaluate((draft) => window.__turns.forEach((l) => l('done', { data: { renders: [{ type: 'source_routing_draft', source_id: 'src_free', draft, note: 'I assumed over 20 years.' }] } })), draft);
    await page.waitForSelector('#popover [data-ae-r-branch="0"]');
    assert.match(await summaryText(page), /If roof age is over 20 years, they go to Insurance claim › Inspection\./);
    assert.match(await page.locator('#popover [data-ae-note]').innerText(), /I assumed over 20 years/);
    assert.equal(log.puts.length, 0, 'a fill saves nothing');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-saved]');
    assert.equal(log.puts[0].default, null);
    assert.equal(log.puts[0].branches[0].title, 'Old roofs');
  });
});

test('lead routing in a window: open({ target: { source_id } }) is the form alone, headed', async () => {
  await routingPage({ width: 1440, height: 900 }, async (page, api) => {
    await page.evaluate(() => { window.__editor = window.FirstMateAutomationEditor.open({ organizationId: 'org_test', target: { source_id: 'src_free' } }); });
    await page.waitForSelector('.fmae-overlay [data-ae-summary]');
    assert.equal(await page.locator('.fmae-overlay .fmaf').count(), 0, 'no conversation');
    assert.equal(api.log.conversations.length, 0);
    assert.match(await page.locator('.fmae-overlay .fmae-solo-head h2').innerText(), /Lead routing/);
  });
});

test('lead routing: what happens next (the organization rules on lead.received for this source), each opening by its ref', async () => {
  const rules = [
    { ref: 'A-X1', title: 'Assign web leads to Dana', enabled: true, words: { when: 'When a new lead arrives', then: ['Assign it to Dana'] }, edit: { where: 'rules', rule_id: 'r1' }, match: 'this_source' },
    { ref: 'A-T2', title: '', enabled: false, words: { when: 'When a new lead arrives', then: ['Tag it storm'] }, edit: { where: 'rules', rule_id: 'r2' }, match: 'every_source' }
  ];
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-r-next]');
    const items = (await page.locator('#popover [data-ae-r-toggle]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    assert.deepEqual(items, ['Assign web leads to Dana', 'When a new lead arrives: Tag it storm off every source'], 'one line each');
    for (const row of await page.locator('#popover [data-ae-r-toggle]').all()) assert.ok((await row.boundingBox()).height < 34, 'one line');
    assert.equal(await page.locator('#popover [data-ae-r-open]').count(), 0, 'the detail behind a click');
    await page.click('#popover [data-ae-r-toggle="A-X1"]');
    assert.match(await page.locator('#popover [data-ae-r-rule="A-X1"] .fmae-next-more').innerText(), /When a new lead arrives: Assign it to Dana/);
    await shot(page, 'routing-next');
    // By default it opens the editor by ref, over the page.
    await page.click('#popover [data-ae-r-open="A-X1"]');
    await page.waitForSelector('.fmae-overlay [data-ae-summary]');
    assert.match(await page.locator('.fmae-overlay [data-ae-summary]').innerText(), /Reminder text/);
  }, { routing: ROUTING({ rules }) });
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await page.evaluate(() => {
      window.__opened = [];
      const host = document.createElement('div'); host.id = 'popover'; document.body.appendChild(host);
      window.FirstMateAutomationEditor.mount(host, { organizationId: 'org_test', compact: true, agent: false, target: { source_id: 'src_free' }, onOpenAutomation: (ref) => window.__opened.push(ref) });
    });
    await page.waitForSelector('#popover [data-ae-r-next]');
    await page.click('#popover [data-ae-r-toggle="A-T2"]');
    await page.click('#popover [data-ae-r-open="A-T2"]');
    assert.deepEqual(await page.evaluate(() => window.__opened), ['A-T2'], 'a host opens it its own way');
    assert.equal(await page.locator('.fmae-overlay').count(), 0);
  }, { routing: ROUTING({ rules }) });
});

test('lead routing: the most useful fields first, the rest under "More fields" (one rule for every source)', async () => {
  // Google LSA's fields as dev answers them: kind of lead first, ids, timestamps and billing state last.
  const P = 'lead_source.provider_fields.';
  const LSA = [
    { key: 'lead_source.kind', label: 'Kind of source', type: 'text', group: 'lead_source', samples: ['connection_lead'] },
    { key: 'lead_source.provider', label: 'Provider', type: 'text', group: 'lead_source', samples: ['google_lsa'] },
    { key: 'lead_source.channel', label: 'Channel', type: 'text', group: 'lead_source', samples: ['paid'] },
    { key: P + 'campaign', label: 'campaign', type: 'text', group: 'provider', samples: ['customers/1234567890/campaigns/5550001'] },
    { key: P + 'category_id', label: 'category id', type: 'text', group: 'provider', samples: ['xcat:service_area_business_roofer'] },
    { key: P + 'created_at_google', label: 'created at google', type: 'text', group: 'provider', samples: ['2026-12-11 01:21:08'] },
    { key: P + 'credit_state', label: 'credit state', type: 'text', group: 'provider', samples: ['PENDING'] },
    { key: P + 'customer_id', label: 'customer id', type: 'text', group: 'provider', samples: ['1234567890'] },
    { key: P + 'feedback_submitted', label: 'feedback submitted', type: 'boolean', group: 'provider', samples: [false] },
    { key: P + 'lead_charged', label: 'lead charged', type: 'boolean', group: 'provider', samples: [true, false] },
    { key: P + 'lead_status', label: 'lead status', type: 'text', group: 'provider', samples: ['BOOKED', 'ACTIVE'] },
    { key: P + 'lead_type', label: 'lead type', type: 'text', group: 'provider', samples: ['PHONE_CALL', 'MESSAGE'] },
    { key: P + 'locale', label: 'locale', type: 'text', group: 'provider', samples: ['en'] },
    { key: P + 'resource_name', label: 'resource name', type: 'text', group: 'provider', samples: ['customers/1234567890/localServicesLeads/1'] },
    { key: P + 'service_id', label: 'service id', type: 'text', group: 'provider', samples: ['roof_repair'] },
    { key: P + 'tracking_extension', label: 'tracking extension', type: 'text', group: 'provider', samples: ['4471'] },
    { key: P + 'tracking_number', label: 'tracking number', type: 'text', group: 'provider', samples: ['+15125550100'] }
  ];
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    const order = await page.evaluate((fields) => window.FirstMateAutomationEditor.model.rankRouteFields(fields).map((f) => f.label), LSA);
    assert.deepEqual(order.slice(0, 6), ['Kind of source', 'Provider', 'Channel', 'category id', 'lead type', 'service id']);
    for (const technical of ['customer id', 'resource name', 'tracking number', 'tracking extension', 'created at google', 'credit state']) assert.ok(order.indexOf(technical) > order.indexOf('lead status'), `${technical} after lead status`);
    // A form's questions come before everything; a server rank wins.
    const withForm = await page.evaluate((fields) => window.FirstMateAutomationEditor.model.rankRouteFields([...fields, { key: 'form_submission.answers.roof_age', label: 'Roof age', type: 'number', group: 'form', samples: [25] }, { key: 'x.zz', label: 'Pinned', rank: -1 }]).map((f) => f.label).slice(0, 3), LSA);
    assert.deepEqual(withForm, ['Pinned', 'Roof age', 'Kind of source']);
  });
});

test('lead routing: five field chips, "More fields" shows the rest and hides them again', async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ key: `lead_source.provider_fields.thing_${i}`, label: `thing ${i}`, type: 'text', group: 'provider', samples: [`v${i}`] }));
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    await page.route('**/v1/crm/organizations/org_test/sources/src_free/fields', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, fields: [...many, { key: 'lead_source.provider_fields.customer_id', label: 'customer id', type: 'text', group: 'provider', samples: ['1234567890'] }, { key: 'form_submission.answers.roof_age', label: 'Roof age', type: 'number', group: 'form', samples: [25] }], tags: [] }) }));
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-summary]');
    await page.click('#popover [data-ae-r-branch-add]');
    const chips = () => page.locator('#popover [data-ae-r-fields="0"] [data-ae-r-add]').allInnerTexts().then((a) => a.map((t) => t.replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' ')));
    assert.deepEqual(await chips(), ['Roof age', 'thing 0', 'thing 1', 'thing 2', 'thing 3']);
    assert.match(await page.locator('#popover [data-ae-r-more="0"]').innerText(), /More fields \(6\)/);
    await shot(page, 'routing-fields-first');
    await page.click('#popover [data-ae-r-more="0"]');
    const all = await chips();
    assert.equal(all.length, 11);
    assert.equal(all.at(-1), 'customer id', 'ids last');
    assert.match(await page.locator('#popover [data-ae-r-more="0"]').innerText(), /Fewer fields/);
    await page.click('#popover [data-ae-r-more="0"]');
    assert.equal((await chips()).length, 5);
  });
});

test('lead routing for a source the catalog does not know (raw:<kind>): the id is encoded and its kind is not offered as a condition', async () => {
  await routingPage({ width: 1280, height: 900 }, async (page) => {
    const asked = [];
    page.on('request', (r) => { if (r.url().includes('/sources/')) asked.push(new URL(r.url()).pathname); });
    await page.route('**/v1/crm/organizations/org_test/sources/raw%3Areferral/routing', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, routing: { ...ROUTING(), source: { id: 'raw:referral', label: 'Referral', channel: '' } } }) }));
    await page.route('**/v1/crm/organizations/org_test/sources/raw%3Areferral/fields', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, fields: [
      { key: 'lead_source.kind', label: 'Kind of source', type: 'text', group: 'lead_source', samples: ['referral'] },
      { key: 'lead_source.source_id', label: 'Source', type: 'text', group: 'lead_source', samples: ['x'] },
      { key: 'lead_source.provider', label: 'Provider', type: 'text', group: 'lead_source', samples: ['angi'] }
    ], tags: [] }) }));
    await mountRouting(page, { target: { source_id: 'raw:referral' } });
    await page.waitForSelector('#popover [data-ae-summary]');
    assert.ok(asked.some((p) => p.endsWith('/sources/raw%3Areferral/routing')), 'encoded in the path');
    assert.match(await summaryText(page), /from Referral go to/);
    await page.click('#popover [data-ae-r-branch-add]');
    assert.deepEqual((await page.locator('#popover [data-ae-r-fields="0"] [data-ae-r-add]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['Provider angi']);
  });
});

test('lead routing: a rule that names no stage shows the stage its leads land in (entry_stage_id) and sends back what it read', async () => {
  const noStage = { ...SHARED_STORM, then: { entry: 'scope', template_id: 'tpl_insurance', stage_id: '', entry_stage_id: 'adjuster', template_name: 'Insurance claim', stage_title: 'Adjuster' } };
  await routingPage({ width: 1280, height: 900 }, async (page, api, log) => {
    await mountRouting(page);
    await page.waitForSelector('#popover [data-ae-r-branch="0"]');
    assert.equal(await page.inputValue('#popover [data-ae-r-stage="0"]'), 'adjuster', 'the entry stage, not the first');
    assert.match(await summaryText(page), /they go to Insurance claim › Adjuster\./);
    assert.equal(await page.locator('#popover [data-ae-save]').isDisabled(), true, 'showing it is not a change');
    const ctx = await page.evaluate(() => window.__view.form.context());
    assert.match(ctx.sr_branches, /tpl_insurance\/adjuster/);
    // A change elsewhere saves the shared rule as it was read: no stage written into it, so no split.
    await page.selectOption('#popover [data-ae-r-stage="default"]', 'new');
    await page.click('#popover [data-ae-save]');
    await page.waitForSelector('#popover [data-ae-saved]');
    assert.deepEqual(log.puts[0].branches[0].then, { entry: 'scope', template_id: 'tpl_insurance' });
    assert.ok(!('split' in log.puts[0]));
  }, { routing: ROUTING({ branches: [noStage] }) });
});
