// GP-318 (GP-317): the agentic flow player (libraries/flows/agentic.js) and the assistant's compact widget card. The
// workspace fills its container (or opens in a window), the header has the flow's title and the widgets opened so far,
// `agent.open` shows first, a reply's `agentic_widget` render opens (or refreshes) a widget, an inline render is a card
// in the message that opens the widget large beside the conversation. A host widget and a platform widget. Runs the real
// player and the real assistant library in Chromium, with the conversation route stubbed (page.route) and a stub
// AssistantAPI and widget runtime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILES = {
  '/libraries/flows/agentic-social-post.js': readFileSync(new URL('../public/libraries/flows/agentic-social-post.js', import.meta.url), 'utf8'),
  '/firstmate-markdown.js': readFileSync(new URL('../public/libraries/doc-markdown/firstmate-markdown.js', import.meta.url), 'utf8'),
  '/platform-assistant.js': readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8'),
  '/libraries/flows/agentic.js': readFileSync(new URL('../public/libraries/flows/agentic.js', import.meta.url), 'utf8')
};
const ORIGIN = 'http://fm.test';
const FLOW = {
  id: 'proposal_generate', version: 3, name: 'Proposal', icon: 'fa-file-signature',
  agent: {
    title: 'Generate Proposal', icon: 'fa-file-signature', instructions: 'Guide the person to a proposal.', open: 'measurements', subject: 'document',
    opening: [{ content: 'I pulled in the measurements.', widgets: ['measurements'] }],
    widgets: [
      { id: 'measurements', label: 'Measurements', icon: 'fa-ruler-combined', source: 'host' },
      { id: 'preview', label: 'Preview', source: 'host' },
      { id: 'photos', label: 'Photos', source: 'platform', widget: 'project.photos', version: '1', config: { limit: 4 } }
    ]
  },
  steps: [{ id: 'measure', title: 'Confirm the measurements' }]
};
const THREAD = { id: 'thr_1', title: 'Generate Proposal', updated_at: '2026-11-29T00:00:00Z' };
const OPENING = [{ id: 'msg_1', role: 'assistant', content: 'I pulled in the measurements for your project. What would you like to do?', created_at: '2026-11-29T00:00:00Z',
  data: { source: 'agentic_flow_opening', flow_id: 'proposal_generate', suggested_replies: ['This is a shingle roof.'],
    renders: [{ type: 'agentic_widget', widget: 'measurements', inline: true, rows: [{ label: 'Squares', value: '32.4' }, { label: 'Pitch', value: '6/12' }, { label: 'Ridges', value: '48 ft' }] }] } }];
const PAGE = `<!doctype html><html><head><style>body{margin:0}#host{display:flex;width:100vw;height:100vh}</style><script>
  window.__log = { mounts: [], refreshes: [], destroys: [], platform: [], sent: [], closed: 0 };
  window.__messages = ${JSON.stringify(OPENING)};
  window.__replies = [];
  window.Portal = { appFlags: { current: () => ({}), has: () => true } };
  window.AssistantAPI = {
    context: async () => ({ main_thread: null, threads: [], agents: [], dashboard: [] }),
    thread: async () => ({ thread: ${JSON.stringify(THREAD)}, messages: JSON.parse(JSON.stringify(window.__messages)) }),
    send: async (org, thread, body) => {
      window.__log.sent.push(body);
      if (window.__delay) await new Promise((resolve) => setTimeout(resolve, window.__delay));
      const reply = window.__replies.shift();
      window.__messages.push({ id: 'u' + window.__log.sent.length, role: 'user', content: body.message, data: {} }, reply);
      return { assistant_message: reply, thread: ${JSON.stringify(THREAD)} };
    }
  };
  // The widget runtime: a platform widget is mounted with FirstMateWidgets.mount.
  window.FirstMateWidgets = { ready: Promise.resolve(), describe: async () => ({}), mount: (el, ref, context) => {
    window.__log.platform.push({ ref, surface: context.surface });
    el.innerHTML = '<div class="stub-platform">platform ' + ref.id + '</div>';
    return { refresh: () => { window.__log.refreshes.push('platform:' + ref.id); }, destroy: () => { window.__log.destroys.push('platform:' + ref.id); } };
  } };
  // The host's widgets: measurements draws a plain card (none of its own); preview draws its own card.
  window.__widgets = {
    measurements: { mount: (el, ctx) => { window.__log.mounts.push({ id: ctx.widget.id, orgId: ctx.orgId, subject: ctx.subject, flow: ctx.flow?.id, open: typeof ctx.open, say: typeof ctx.say });
      el.innerHTML = '<div class="stub-measurements">32.4 squares</div>';
      return { refresh: () => { window.__log.refreshes.push('measurements'); }, destroy: () => { window.__log.destroys.push('measurements'); } }; } },
    preview: { size: 'large', mount: (el, ctx) => { window.__log.mounts.push({ id: ctx.widget.id, render: ctx.render?.title }); el.innerHTML = '<div class="stub-preview">the proposal</div>'; return { destroy: () => { window.__log.destroys.push('preview'); } }; },
      card: (render) => '<div class="stub-card">Proposal card: ' + render.note + '</div>' }
  };
</script><script src="/firstmate-markdown.js"></script><script src="/platform-assistant.js"></script><script src="/libraries/flows/agentic.js"></script></head><body><div id="host"></div></body></html>`;

async function withPage(viewport, run){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    const conversations = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      if (FILES[pathname]) return route.fulfill({ contentType: 'text/javascript', body: FILES[pathname] });
      if (pathname === '/v1/flows/organizations/org_1/agentic/proposal_generate/conversation' && route.request().method() === 'POST') {
        conversations.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, thread: THREAD, flow: FLOW }) });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await run(page, conversations);
  } finally { await browser.close(); }
}

const openInHost = (page) => page.evaluate(() => { window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'), {
  orgId: 'org_1', flowId: 'proposal_generate', subject: { document_id: 'doc_1', project_id: 'prj_1' }, widgets: window.__widgets,
  getContext: () => ({ document_tab: 'proposal' }), onClose: () => { window.__log.closed++; } }); });
const chips = (page) => page.$$eval('[data-fmaf-chips] .fmaf-chip', (rows) => rows.map((row) => `${row.textContent.trim()}${row.getAttribute('aria-selected') === 'true' ? '*' : ''}`));
const shownPane = (page) => page.$$eval('.fmaf-pane', (panes) => panes.filter((pane) => !pane.hidden).map((pane) => pane.dataset.fmafPane));
const reply = (page, message) => page.evaluate((m) => { window.__replies.push(m); }, message);
// A tap first, as a person does: on a phone a field takes the focus only from the person's own tap (GP-366).
const send = async (page, value) => { const box = page.locator('.fma-ws-compose textarea, .fma-ws-compose input').first(); await box.click(); await box.fill(value); await page.keyboard.press('Enter'); };

test('social post widgets load in the agentic workspace and share unsaved edits', async () => {
  await withPage({ width: 1400, height: 820 }, async page => {
    const widgets = ['compose','destinations'].map(id => ({ id, label:id, source:'social_post', config:{section:id}, phone:'pane' }));
    await page.route('**/agentic/social_post/conversation', route => route.fulfill({ json:{ok:true, thread:THREAD, flow:{
      ...FLOW, id:'social_post', agent:{title:'Social post',open:'compose',subject:'none',widgets}
    }}}));
    await page.evaluate(() => {
      window.__messages = [];
      window.PlatformAPI = {publication:{invoke:async (_,action) => ({value:action.endsWith('draft.read') ?
        {post:{text:'',title:'',channels:[],media_ids:[]},revision:0} :
        {assets:[],checks:[{channel:'facebook',name:'Facebook',issues:[],limit:5000}],ready:false}})}};
      window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'),{orgId:'org_1',flowId:'social_post',initialCaption:'Spring update'});
    });
    const caption = page.locator('[data-caption]');
    assert.equal(await caption.inputValue({timeout:6000}), 'Spring update');
    await caption.fill('Roof inspection');
    await page.evaluate(() => window.__flow.show('destinations'));
    await page.locator('[data-channel=facebook]').click({timeout:3000});
    await page.evaluate(() => window.__flow.show('compose'));
    assert.equal(await caption.inputValue(), 'Roof inspection');
  });
});

test('in a container: the title, the opening widget, an inline card, a reply that opens a platform widget, a refresh', async () => {
  await withPage({ width: 1400, height: 820 }, async (page, conversations) => {
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    assert.deepEqual(conversations, [{ document_id: 'doc_1', project_id: 'prj_1', reopen: true }], 'one conversation request, for the subject');
    assert.equal(await page.locator('.fmaf-overlay').count(), 0, 'not a window over the page: it fills the container');
    assert.equal(await page.evaluate(() => document.querySelector('#host > .fmaf.is-host') !== null), true);
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Generate Proposal');
    assert.deepEqual(await chips(page), ['Measurements*'], 'the header lists only what is open: agent.open first');
    const mount = await page.evaluate(() => window.__log.mounts[0]);
    assert.deepEqual(mount, { id: 'measurements', orgId: 'org_1', subject: { document_id: 'doc_1', project_id: 'prj_1' }, flow: 'proposal_generate', open: 'function', say: 'function' });
    // The conversation is on the left, the widget on the right.
    const [chatBox, contentBox] = await Promise.all(['.fmaf-ws > .fma-ws-chat', '.fmaf-ws > .fma-ws-content'].map((s) => page.locator(s).boundingBox()));
    assert.ok(chatBox.x < contentBox.x, 'the conversation is on the left');

    // The opening message's inline render: a compact card with the widget's label and its rows.
    const card = page.locator('.fma-wcard[data-fma-widget-open="measurements"]');
    await card.waitFor();
    assert.equal((await card.locator('.fma-wcard-title').textContent()).trim(), 'Measurements', 'the card takes the widget\'s label');
    assert.deepEqual(await card.locator('.fma-wcard-row').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim())), ['Squares 32.4', 'Pitch 6/12', 'Ridges 48 ft']);

    // A reply opens the platform widget: it joins the header and shows; the measurements stay drawn, hidden.
    await reply(page, { id: 'msg_2', role: 'assistant', content: 'Here are the photos.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', open: true }] } });
    await send(page, 'Show me the photos.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="photos"] .stub-platform');
    assert.deepEqual(await chips(page), ['Measurements', 'Photos*']);
    assert.deepEqual(await shownPane(page), ['photos']);
    assert.deepEqual(await page.evaluate(() => window.__log.platform), [{ ref: { id: 'project.photos', version: '1', target: { scope: 'project', organizationId: 'org_1', projectId: 'prj_1' }, config: { limit: 4 } }, surface: 'project' }]);
    const context = await page.evaluate(() => window.__log.sent[0].ui_context);
    assert.equal(context.surface, 'agentic_flow');
    assert.equal(context.flow_id, 'proposal_generate');
    assert.equal(context.document_tab, 'proposal', 'the host\'s context is added');

    // Tapping the inline card opens the measurements large again, without drawing them again.
    await card.click();
    assert.deepEqual(await chips(page), ['Measurements*', 'Photos']);
    assert.deepEqual(await shownPane(page), ['measurements']);
    assert.equal(await page.evaluate(() => window.__log.mounts.filter((row) => row.id === 'measurements').length), 1);

    // A reply that opens a widget already open refreshes it; a host card draws the host's own card.
    await reply(page, { id: 'msg_3', role: 'assistant', content: 'Updated the pitch, and here is the proposal.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', open: true }, { type: 'agentic_widget', widget: 'preview', open: true, inline: true, title: 'Your proposal', note: '2 options' }] } });
    await send(page, 'Change the pitch to 7/12 and make the proposal.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="preview"] .stub-preview');
    assert.deepEqual(await page.evaluate(() => window.__log.refreshes), ['platform:project.photos'], 'the photos, already open, were refreshed');
    assert.deepEqual(await chips(page), ['Measurements', 'Photos', 'Preview*'], 'one shown at a time; no step count');
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf').dataset.layout), 'expanded', 'size large: to the frame\'s edges (GP-394)');
    assert.equal(await page.evaluate(() => window.__log.mounts.find((row) => row.id === 'preview').render), 'Your proposal', 'the widget is told which render opened it');
    assert.equal((await page.locator('.fma-wcard[data-fma-widget-open="preview"] .stub-card').textContent()).trim(), 'Proposal card: 2 options');

    // The switcher switches; refresh() redraws the one shown; the X closes and destroys every widget.
    await page.click('.fmaf-chip[data-fmaf-widget="measurements"]');
    assert.deepEqual(await shownPane(page), ['measurements']);
    await page.evaluate(() => window.__flow.refresh());
    assert.deepEqual(await page.evaluate(() => window.__log.refreshes), ['platform:project.photos', 'measurements']);
    await page.click('[data-fmaf-close]');
    assert.equal(await page.locator('.fmaf').count(), 0);
    assert.deepEqual(await page.evaluate(() => ({ closed: window.__log.closed, destroys: window.__log.destroys.sort() })), { closed: 1, destroys: ['measurements', 'platform:project.photos', 'preview'] });
  });
});

test('a redraw keeps what is already drawn: only the new messages go in, and a phone\'s widget stays where it is (GP-397)', async () => {
  const watch = (page) => page.evaluate(() => {
    const msgs = document.querySelector('[data-fma="msgs"]');
    window.__kept = [...msgs.querySelectorAll(':scope > .fma-msg.assistant, :scope > .fma-wcard, .fmaf-live')];
    window.__live = document.querySelector('.fmaf-live');
    window.__liveParent = window.__live?.parentElement || null;
    window.__removed = [];
    new MutationObserver((records) => { for (const record of records) for (const node of record.removedNodes) if (node.nodeType === 1) window.__removed.push(node); }).observe(msgs, { childList: true, subtree: true });
  });
  const after = (page) => page.evaluate(() => ({
    kept: window.__kept.every((node) => node.isConnected),
    removed: window.__removed.filter((node) => !node.isConnected && !node.matches('.fma-typing, .fma-replies')).map((node) => node.className),
    moved: window.__removed.filter((node) => node.isConnected).map((node) => node.className),
    liveStayed: !window.__live || window.__live.parentElement === window.__liveParent
  }));
  // A desktop: a reply and a refresh redraw the conversation; the opening message and its card are the same nodes.
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await openInHost(page);
    await page.waitForSelector('.fma-wcard[data-fma-widget-open="measurements"]');
    await watch(page);
    await reply(page, { id: 'msg_2', role: 'assistant', content: 'Here are the photos.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', open: true }] } });
    await send(page, 'Show me the photos.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="photos"] .stub-platform');
    await page.waitForFunction(() => !document.querySelector('[data-fma="msgs"] .fma-typing'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(150);
    const result = await after(page);
    assert.equal(result.kept, true, 'the messages drawn before are the same nodes');
    assert.deepEqual(result.removed, [], 'nothing but the typing dots and the old answers to tap was taken out');
    assert.deepEqual(result.moved, [], 'nothing was taken out and put back');
    assert.equal(await page.locator('[data-fma="msgs"] > .fma-msg.user.fma-anim').count(), 1, 'the new message comes in');
  });
  // A phone: the widget drawn in the conversation is never taken out of its card by a redraw.
  await withPage({ width: 390, height: 800 }, async (page) => {
    await openInHost(page);
    await page.waitForSelector('.fmaf-slot.is-live .fmaf-live .stub-measurements');
    await watch(page);
    await reply(page, { id: 'msg_2', role: 'assistant', content: 'Noted.', data: {} });
    await send(page, 'It is a shingle roof.');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-fma="msgs"] > .fma-msg.assistant')].some((node) => node.textContent.includes('Noted.')));
    const result = await after(page);
    assert.equal(result.kept, true, 'the messages and the live widget are the same nodes');
    assert.equal(result.liveStayed, true, 'the live widget stays in its card');
    assert.deepEqual(result.moved, [], 'nothing was taken out and put back');
  });
});

test('opened again, the widgets its replies opened are back in the header', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.evaluate(() => { window.__messages.push({ id: 'u1', role: 'user', content: 'Photos', data: {} }, { id: 'msg_2', role: 'assistant', content: 'Here.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', open: true }] } }); });
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="photos"] .stub-platform');
    assert.deepEqual(await chips(page), ['Measurements', 'Photos*'], 'the last one opened is shown');
    assert.equal(await page.evaluate(() => window.__log.mounts.length), 0, 'a widget not shown is not drawn');
  });
});

test('a fresh conversation opens on the widget its opening names, not agent.open (GP-341)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.route(`${ORIGIN}/v1/flows/organizations/org_1/agentic/proposal_generate/conversation`, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, thread: THREAD,
      flow: { ...FLOW, agent: { ...FLOW.agent, widgets: [{ id: 'company_type', label: 'Your company', source: 'host' }, ...FLOW.agent.widgets] } } }) }));
    await page.evaluate(() => {
      window.__messages = [{ id: 'msg_1', role: 'assistant', content: 'Let\'s get set up.', data: { source: 'agentic_flow_opening' } },
        { id: 'msg_2', role: 'assistant', content: 'What kind of company are you?', data: { source: 'agentic_flow_opening', renders: [{ type: 'agentic_widget', widget: 'company_type', inline: true }] } }];
      window.__widgets.company_type = { mount: (el) => { el.innerHTML = '<div class="stub-company">company type</div>'; return {}; } };
    });
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="company_type"] .stub-company');
    assert.deepEqual(await chips(page), ['Your company*'], 'the measurements wait until the flow reaches them');
    assert.equal(await page.evaluate(() => window.__log.mounts.length), 0, 'measurements not drawn');
  });
});

test('an opening that asks with replies and names no widget opens none, not agent.open (GP-381)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => {
      window.__messages = [{ id: 'msg_1', role: 'assistant', content: 'This project has no measurements yet. Order a report, or enter them manually?',
        data: { source: 'agentic_flow_opening', suggested_replies: ['Order a measurement report', 'Enter them manually'] } }];
    });
    await openInHost(page);
    await page.getByText('Enter them manually').first().waitFor();
    await page.waitForTimeout(400);
    assert.deepEqual(await chips(page), [], 'nothing is open before the person picks');
    assert.equal(await page.evaluate(() => window.__log.mounts.length), 0, 'measurements not drawn');
  });
});

test('a registered widget source draws its widgets and cards, with the conversation in ctx (GP-321)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.route(`${ORIGIN}/v1/flows/organizations/org_1/agentic/proposal_generate/conversation`, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, thread: THREAD, run: { id: 'run_1' },
      flow: { ...FLOW, agent: { ...FLOW.agent, open: 'roof', widgets: [...FLOW.agent.widgets, { id: 'roof', label: 'Roof type', source: 'step' }] } } }) }));
    await page.evaluate(() => {
      window.__messages[0].data.renders.push({ type: 'agentic_widget', widget: 'roof', inline: true });
      window.FirstMateAgenticFlow.registerSource('step', {
        mount: (el, ctx) => { el.innerHTML = '<div class="stub-step">step ' + ctx.widget.id + ' in ' + ctx.conversation.run.id + '</div>'; return {}; },
        card: (render, ctx) => '<div class="stub-step-card">' + ctx.widget.label + '</div>'
      });
    });
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="roof"] .stub-step');
    assert.equal((await page.textContent('.stub-step')).trim(), 'step roof in run_1');
    assert.equal((await page.locator('.fma-wcard[data-fma-widget-open="roof"] .stub-step-card').textContent()).trim(), 'Roof type');
  });
});

test('with no container it opens in a window over the page, and Escape closes it', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.evaluate(() => { window.__flow = window.FirstMateAgenticFlow.open(null, { orgId: 'org_1', flowId: 'proposal_generate', widgets: window.__widgets, onClose: () => { window.__log.closed++; } }); });
    await page.waitForSelector('.fmaf-overlay .fmaf[role="dialog"] .stub-measurements');
    await page.locator('[data-fmaf-close]').focus();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fmaf-overlay'));
    assert.equal(await page.evaluate(() => window.__log.closed), 1);
  });
});

test('on a phone it is one chat: widgets in the conversation, one full-screen pane behind a toggle, a back arrow (GP-366)', async () => {
  await withPage({ width: 420, height: 560 }, async (page) => {
    await openInHost(page);
    const visible = (selector) => page.locator(selector).first().isVisible();
    // The opening widget is drawn in its card in the conversation, not on another side.
    await page.waitForSelector('.fma-wcard[data-fma-widget-open="measurements"] .fmaf-slot.is-live .fmaf-live .stub-measurements');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.fmafPhone), 'open', 'the page knows: its bottom bar steps aside');
    assert.equal(await visible('.fmaf-back'), true, 'a back arrow');
    for (const gone of ['.fmaf-agent-toggle', '.fmaf-close', '.fmaf-mark', '.fmaf-chips']) assert.equal(await visible(gone), false, `${gone} is not on a phone`);
    assert.equal(await visible('[data-fmaf-toggle]'), false, 'no toggle until there is a pane');
    assert.equal(await visible('.fmaf-slot.is-live .fmaf-slot-card'), false, 'the live widget takes its card\'s place');
    // The answers to tap are fixed just above the message box, out of the scrolling conversation (Jack).
    await page.waitForSelector('.fmaf-replies-slot [data-fma-reply="This is a shingle roof."]');
    assert.equal(await page.locator('[data-fma="msgs"] .fma-replies').count(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf-replies-slot').nextElementSibling?.classList.contains('fma-ws-compose')), true);
    // A tap inside the widget is the widget's own: it does not reopen anything.
    await page.click('.stub-measurements');
    assert.equal(await page.evaluate(() => window.__log.mounts.filter((row) => row.id === 'measurements').length), 1);
    // A reply that shows the measurements again: the live widget moves to the newest card, the old one is compact.
    await reply(page, { id: 'msg_2', role: 'assistant', content: 'Changed the pitch.', data: { renders: [{ type: 'agentic_widget', widget: 'measurements', open: true }] } });
    await send(page, 'Make the pitch 7/12.');
    await page.waitForFunction(() => document.querySelectorAll('[data-fmaf-slot="measurements"]').length === 2);
    assert.deepEqual(await page.$$eval('[data-fmaf-slot="measurements"]', (slots) => slots.map((slot) => slot.classList.contains('is-live'))), [false, true]);
    assert.equal(await page.evaluate(() => window.__log.mounts.filter((row) => row.id === 'measurements').length), 1, 'moved, not drawn again');
    // A pane widget (the document) opens full screen over the conversation; the message box stays.
    await reply(page, { id: 'msg_3', role: 'assistant', content: 'Here is the proposal.', data: { renders: [{ type: 'agentic_widget', widget: 'preview', open: true }] } });
    await send(page, 'Make the proposal.');
    await page.waitForSelector('.fmaf-content .fmaf-pane[data-fmaf-pane="preview"] .stub-preview');
    await page.waitForFunction(() => document.querySelector('.fmaf').dataset.view === 'pane');
    assert.equal(await visible('[data-fmaf-toggle]'), true, 'the chat / pane toggle');
    assert.equal(await visible('.fma-ws-compose textarea, .fma-ws-compose input'), true, 'the message box stays under the pane');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-fma="msgs"]')).paddingBottom), '0px', 'no room under the mini chat');
    // The mini chat is the newest message, not a chat (GP-392): no scrolling, fade or pane shadow, and no card for the
    // widget already open in the pane.
    assert.equal(await visible('.fma-wcard[data-fma-widget-open="preview"]'), false, 'the open pane\'s card is not under it');
    assert.deepEqual(await page.evaluate(() => { const msgs = getComputedStyle(document.querySelector('[data-fma="msgs"]')); return { overflow: msgs.overflowY, mask: msgs.maskImage || msgs.webkitMaskImage, shadow: getComputedStyle(document.querySelector('.fmaf-content')).boxShadow }; }), { overflow: 'hidden', mask: 'none', shadow: 'none' });
    // Said with the pane showing, the reply is in the mini chat between the pane and the message box; the toggle goes
    // back to the chat, the pane shrinking away.
    await reply(page, { id: 'msg_4', role: 'assistant', content: 'It has two options.', data: {} });
    await send(page, 'What does it show?');
    await page.waitForSelector('.fma-msg.assistant:has-text("It has two options.")');
    await page.waitForTimeout(600);
    const strip = await page.evaluate(() => { const pane = document.querySelector('.fmaf-content').getBoundingClientRect(), box = document.querySelector('.fma-ws-compose').getBoundingClientRect(), said = [...document.querySelectorAll('.fma-msg.assistant')].at(-1).getBoundingClientRect(); return { paneBottom: pane.bottom, boxTop: box.top, saidTop: said.top, saidBottom: said.bottom }; });
    assert.ok(strip.paneBottom < strip.boxTop - 60, 'room for the mini chat under the pane');
    assert.ok(strip.saidTop >= strip.paneBottom - 1 && strip.saidBottom <= strip.boxTop + 1, 'the reply shows between the pane and the message box');
    await page.click('[data-fmaf-view="chat"]');
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf').dataset.view), 'chat');
    assert.equal(await visible('.fma-wcard[data-fma-widget-open="preview"]'), true, 'the full chat still shows the card');
    // A reply's upload offer is with its answers to tap, above the message box, not in the conversation (GP-392).
    await reply(page, { id: 'msg_5', role: 'assistant', content: 'Next, the wording.', data: { suggested_replies: ['The wording\'s good'], renders: [{ type: 'upload_offer', label: 'Upload a proposal or contract', message: 'Here it is.' }] } });
    await send(page, 'Looks good.');
    await page.waitForSelector('.fmaf-replies-slot [data-fma-reply="The wording\'s good"]');
    assert.equal(await page.locator('.fmaf-replies-slot [data-fma-upload]').count(), 1, 'the upload offer is with the answers');
    assert.equal(await page.locator('[data-fma="msgs"] [data-fma-upload]').count(), 0, 'and not in the conversation');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.click('.fmaf-replies-slot [data-fma-upload]')]);
    assert.ok(chooser, 'its tap still opens the file picker');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-fma="msgs"]')).paddingBottom), '48px', 'half an inch under the thread on a phone: its end shows');
    // Back: the host's (phone) back steps up through the turns; the header's arrow leaves; the page's bottom bar comes back.
    await page.evaluate(() => { const msgs = document.querySelector('[data-fma="msgs"]'); msgs.scrollTop = msgs.scrollHeight; });
    const scrolled = await page.evaluate(() => document.querySelector('[data-fma="msgs"]').scrollTop);
    assert.ok(scrolled > 0, 'the conversation is longer than the screen');
    // The phone's own back (the host calls back()) steps up a turn; the header's arrow leaves at once.
    assert.equal(await page.evaluate(() => window.__flow.back()), true);
    assert.equal(await page.evaluate(() => window.__log.closed), 0, 'back went up a turn, not out');
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate((before) => document.querySelector('[data-fma="msgs"]').scrollTop < before, scrolled));
    await page.evaluate(() => { document.querySelector('[data-fma="msgs"]').scrollTop = 0; });
    assert.equal(await page.evaluate(() => window.__flow.back()), false, 'at the top there is nothing to step back to');
    await page.evaluate(() => { const msgs = document.querySelector('[data-fma="msgs"]'); msgs.scrollTop = msgs.scrollHeight; });
    await page.click('.fmaf-back');
    assert.equal(await page.evaluate(() => window.__log.closed), 1, 'the arrow leaves from anywhere');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.fmafPhone ?? null), null);
  });
});

test('the opener\'s header actions run, and the workspace announces itself to the dev console (GP-317, GP-319)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.evaluate(() => {
      window.__events = [];
      for (const name of ['fm:agentic-flow:open', 'fm:agentic-flow:close']) window.addEventListener(name, (event) => window.__events.push([name, event.detail.flowId, Object.keys(event.detail).sort().join(',')]));
      window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'), { orgId: 'org_1', flowId: 'proposal_generate', subject: { document_id: 'doc_1' }, widgets: window.__widgets,
        actions: [{ id: 'stepped', label: 'Step by step', icon: 'fa-list-ol', run: () => { window.__log.action = 'stepped'; } }], files: [{ label: 'Tools', path: 'public/v1/documents/proposal-assistant.ts' }] });
    });
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    await page.click('[data-fmaf-action="0"]');
    assert.equal(await page.evaluate(() => window.__log.action), 'stepped');
    await page.waitForFunction(() => window.__events.length > 0);
    assert.deepEqual(await page.evaluate(() => window.__events[0]), ['fm:agentic-flow:open', 'proposal_generate', 'files,flowId,key,name,orgId,reload,widgets']);
    // A late dev console asks; a saved definition renames the header.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('fm:agentic-flow:query')));
    assert.equal(await page.evaluate(() => window.__events.filter((row) => row[0] === 'fm:agentic-flow:open').length), 2);
    await page.evaluate(() => { const detail = []; window.addEventListener('fm:agentic-flow:open', (event) => detail.push(event.detail), { once: true }); window.dispatchEvent(new CustomEvent('fm:agentic-flow:query')); detail[0].reload({ name: 'Proposal', agent: { ...window.__flow.flow.agent, title: 'Build a proposal' } }); });
    assert.equal(await page.textContent('[data-fmaf-title]'), 'Build a proposal');
    await page.evaluate(() => window.__flow.close());
    assert.equal(await page.evaluate(() => window.__events.at(-1)[0]), 'fm:agentic-flow:close');
  });
});

// GP-599 (flows.md "The card"): the form builder's layout. The agent on the page's background with the opener's way back
// and the flow's pill over it; the widgets in a card whose top row is the opener's bar, every tab it offers and its
// button after them. A tab draws its widget and tells the opener; with the agent hidden the way back stays in view.
const openCard = (page, phone = false) => page.evaluate((isPhone) => {
  window.__shown = [];
  const before = document.createElement('input'); before.className = 'stub-name'; before.value = 'Contact us';
  const after = document.createElement('button'); after.className = 'stub-publish'; after.textContent = 'Publish';
  window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'), {
    orgId: 'org_1', flowId: 'proposal_generate', subject: { document_id: 'doc_1' }, widgets: { ...window.__widgets, preview: { ...window.__widgets.preview, label: () => 'Preview (3)' } },
    phone: isPhone, card: true, open: 'measurements', tabs: ['preview', 'measurements', 'photos'], bar: { before, after },
    back: { label: 'Forms', run: () => { window.__log.back = (window.__log.back || 0) + 1; } }, onShow: (id) => { window.__shown.push(id); } });
}, phone);

test('the card: the way back and the pill over the agent, the tabs and the opener\'s bar in the card (GP-599)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await openCard(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf').classList.contains('is-card')), true);
    // Over the agent: Forms, then the flow's title as a pill; no X.
    assert.deepEqual(await page.$$eval('.fma-ws-chat > .fmaf-lead > *', (rows) => rows.filter((row) => !row.hidden).map((row) => row.textContent.trim())), ['Forms', 'Generate Proposal']);
    assert.equal(await page.locator('[data-fmaf-close]').count(), 0, 'the way back replaces the X');
    // The card's top row: the opener's bar, every tab offered (in its order, the host's label), then its button.
    assert.deepEqual(await page.$$eval('.fma-ws-content > .fmaf-cardhead :is(.stub-name,.fmaf-chip,.stub-publish)', (rows) => rows.map((row) => row.value || `${row.textContent.trim()}${row.getAttribute('aria-selected') === 'true' ? '*' : ''}`)),
      ['Contact us', 'Preview (3)', 'Measurements*', 'Photos', 'Publish']);
    assert.deepEqual(await page.evaluate(() => window.__shown), ['measurements']);
    // A tab not drawn yet is drawn when tapped, and the opener hears it.
    await page.click('.fmaf-chip[data-fmaf-widget="photos"]');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="photos"] .stub-platform');
    assert.deepEqual(await page.evaluate(() => window.__shown), ['measurements', 'photos']);
    assert.deepEqual(await shownPane(page), ['photos']);
    // The agent hidden: the way back moves to the card's top row, and back again.
    await page.evaluate(() => window.__flow.setChatHidden(true));
    assert.equal(await page.evaluate(() => !!document.querySelector('.fmaf-cardhead > .fmaf-lead [data-fmaf-leave]')), true);
    await page.evaluate(() => window.__flow.setChatHidden(false));
    assert.equal(await page.evaluate(() => !!document.querySelector('.fma-ws-chat > .fmaf-lead [data-fmaf-leave]')), true);
    await page.click('[data-fmaf-leave]');
    assert.equal(await page.evaluate(() => window.__log.back), 1, 'the way back is the opener\'s');
  });
  // A phone: the bar and the tabs are rows under the title; a tab draws its widget in the conversation; back is the opener's.
  await withPage({ width: 390, height: 800 }, async (page) => {
    await openCard(page, true);
    await page.waitForSelector('.fmaf.is-phone .fmaf-chip[data-fmaf-widget="photos"]');
    assert.equal(await page.locator('.fmaf-head .stub-publish').isVisible(), true);
    await page.click('.fmaf-chip[data-fmaf-widget="photos"]');
    await page.waitForSelector('.fmaf-live[data-fmaf-pane="photos"] .stub-platform');
    assert.equal(await page.evaluate(() => window.__shown.at(-1)), 'photos');
    await page.click('[data-fmaf-back]');
    assert.equal(await page.evaluate(() => window.__log.back), 1);
  });
});

// GP-323 (GP-317, flows.md "Chaining"): a reply's agentic_flow_next render hands off to the next flow in the same
// workspace: the host's onNext gives its record and widgets, the old widgets are destroyed, the next flow's header,
// widgets and conversation come in place, the dev console hears close then open, and onClose is not called.
const SETUP = {
  id: 'documents_setup', version: 1, name: 'Set up documents', icon: 'fa-gears',
  agent: { title: 'Set up your documents', icon: 'fa-gears', instructions: 'Set up the documents.', open: 'company', subject: 'none', next: { flow: 'proposal_generate', label: 'Your first proposal' },
    opening: [{ content: 'Tell me about your company.' }], widgets: [{ id: 'company', label: 'Company', source: 'host' }] },
  steps: [{ id: 'company', title: 'Your company' }]
};
const SETUP_THREAD = { id: 'thr_setup', title: 'Set up your documents', updated_at: '2026-11-29T00:00:00Z' };
const chained = (page, onNext) => page.evaluate((withNext) => {
  window.__events = [];
  for (const name of ['fm:agentic-flow:open', 'fm:agentic-flow:close']) window.addEventListener(name, (event) => window.__events.push([name.split(':').pop(), event.detail.flowId]));
  const proposalThread = window.AssistantAPI.thread;
  window.__setupMessages = [{ id: 's1', role: 'assistant', content: 'Tell me about your company.', created_at: '2026-11-29T00:00:00Z', data: { source: 'agentic_flow_opening', flow_id: 'documents_setup' } }];
  window.AssistantAPI.thread = (org, id) => id === 'thr_setup' ? Promise.resolve({ thread: { id: 'thr_setup' }, messages: JSON.parse(JSON.stringify(window.__setupMessages)) }) : proposalThread(org, id);
  window.__nextAsked = [];
  window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'), {
    orgId: 'org_1', flowId: 'documents_setup', subject: { project_id: 'prj_1' },
    widgets: { company: { mount: (el) => { el.innerHTML = '<div class="stub-company">Roofing Co</div>'; return { destroy: () => { window.__log.destroys.push('company'); } }; } } },
    ...(withNext ? { onNext: async (asked) => { window.__nextAsked.push({ flow: asked.flow, from: asked.from, render: asked.render.type }); return { subject: { document_id: 'doc_new', project_id: 'prj_1' }, widgets: window.__widgets }; } } : {}),
    onClose: () => { window.__log.closed++; } });
}, onNext);
async function withChain(viewport, run){
  await withPage(viewport, async (page, conversations) => {
    const asked = [];
    await page.route(`${ORIGIN}/v1/flows/organizations/org_1/agentic/*/conversation`, (route) => {
      const flowId = new URL(route.request().url()).pathname.split('/').at(-2);
      asked.push([flowId, route.request().postDataJSON()]);
      const body = flowId === 'documents_setup' ? { ok: true, thread: SETUP_THREAD, flow: SETUP } : { ok: true, thread: THREAD, flow: FLOW };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await run(page, asked);
  });
}
const handOff = async (page) => {
  await reply(page, { id: 's2', role: 'assistant', content: 'Your documents are set up. Now your first proposal.', data: { renders: [{ type: 'agentic_flow_next', flow: 'proposal_generate', label: 'Your first proposal' }] } });
  await send(page, 'We are a roofing company.');
};

test('chaining: agentic_flow_next opens the next flow in place with the record the host gives', async () => {
  await withChain({ width: 1400, height: 820 }, async (page, asked) => {
    await chained(page, true);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="company"] .stub-company');
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Set up your documents');
    const frame = await page.evaluateHandle(() => document.querySelector('#host > .fmaf'));
    await handOff(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    assert.deepEqual(await page.evaluate(() => window.__nextAsked), [{ flow: 'proposal_generate', from: 'documents_setup', render: 'agentic_flow_next' }]);
    assert.deepEqual(asked, [['documents_setup', { project_id: 'prj_1', reopen: true }], ['proposal_generate', { document_id: 'doc_new', project_id: 'prj_1', continue_thread: 'thr_setup' }]], 'the next conversation is for the record the host gave, in the same chat');
    assert.equal(await page.evaluate((el) => el === document.querySelector('#host > .fmaf') && document.querySelectorAll('.fmaf').length === 1, frame), true, 'the same workspace, in place');
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Set up your documents', 'the header keeps the workflow the person started (Jack, GP-366)');
    assert.equal(await page.evaluate(() => window.__flow.flowId), 'proposal_generate');
    assert.deepEqual(await chips(page), ['Measurements*'], 'the next flow\'s widgets only');
    assert.equal(await page.locator('.fmaf-pane[data-fmaf-pane="company"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__log.destroys), ['company'], 'the old flow\'s widgets are destroyed');
    // Its conversation: the next flow's opening, with its card; the setup's messages are gone.
    await page.locator('.fma-wcard[data-fma-widget-open="measurements"]').waitFor();
    assert.equal(await page.locator('.fmaf-ws .fma-msgs').innerText().then((value) => value.includes('Tell me about your company')), false);
    assert.equal(await page.locator('.fmaf-ws .fma-msgs').innerText().then((value) => value.includes('I pulled in the measurements for your project')), true);
    assert.deepEqual(await page.evaluate(() => window.__events), [['open', 'documents_setup'], ['close', 'documents_setup'], ['open', 'proposal_generate']]);
    assert.equal(await page.evaluate(() => window.__log.closed), 0, 'a handoff is not a close');
    // The person goes on in the next flow's conversation; its context names it.
    await reply(page, { id: 'msg_9', role: 'assistant', content: 'Here is the preview.', data: { renders: [{ type: 'agentic_widget', widget: 'preview', open: true }] } });
    await send(page, 'Make it.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="preview"] .stub-preview');
    const context = await page.evaluate(() => window.__log.sent.at(-1).ui_context);
    assert.equal(context.flow_id, 'proposal_generate');
    assert.equal(context.document_id, 'doc_new');
    await page.click('[data-fmaf-close]');
    assert.equal(await page.evaluate(() => window.__log.closed), 1);
  });
});

test('chaining: without onNext the next flow gets the same record; a host that answers null stays', async () => {
  await withChain({ width: 420, height: 820 }, async (page, asked) => {
    await chained(page, false);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="company"] .stub-company', { state: 'attached' });
    await handOff(page);
    // The opener's widgets only (none of the proposal's): its pane says so.
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .fmaf-state', { state: 'attached' });
    assert.deepEqual(asked.at(-1), ['proposal_generate', { project_id: 'prj_1', continue_thread: 'thr_setup' }]);
    assert.equal(await page.locator('.fmaf-ws > .fma-ws-chat').isVisible(), true, 'on a phone the next flow\'s conversation shows first');
  });
  await withChain({ width: 1400, height: 820 }, async (page, asked) => {
    await page.evaluate(() => {
      window.__flow = window.FirstMateAgenticFlow.open(document.getElementById('host'), { orgId: 'org_1', flowId: 'documents_setup', widgets: { company: { mount: (el) => { el.innerHTML = '<div class="stub-company">Roofing Co</div>'; } } },
        onNext: async () => null });
    });
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="company"] .stub-company');
    await handOff(page);
    await page.waitForFunction(() => document.querySelector('.fmaf-ws .fma-msgs')?.innerText.includes('Your documents are set up'));
    await page.waitForTimeout(150);
    assert.equal(asked.length, 1, 'no second conversation');
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Set up your documents');
  });
});

test('with nothing to show the conversation sits centred; a flow that cannot open says why there (GP-349)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await page.route(`${ORIGIN}/v1/flows/organizations/org_1/agentic/proposal_generate/conversation`, (route) => route.fulfill({ status: 400, contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'invalid_request', message: 'This flow works on a document: say which.' }) }));
    await openInHost(page);
    await page.waitForSelector('.fma-ws-agent .fmaf-agent-off');
    assert.equal(await page.evaluate(() => document.querySelector('.fma-ws').dataset.content), 'empty', 'the workspace stays empty: no note on the other side');
    assert.match(await page.textContent('.fma-ws-agent'), /works on a document/, 'the reason is in the conversation');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fma-ws-content')).visibility), 'hidden');
    await page.waitForTimeout(400);
    assert.match(await page.textContent('.fma-ws-agent'), /works on a document/, 'the assistant does not draw over it');
  });
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    assert.equal(await page.evaluate(() => document.querySelector('.fma-ws').dataset.content), undefined, 'a widget takes the centring off');
  });
});

test('a widget that finishes while the agent answers leaves the typing dots in its place, never the centred chat (GP-357)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    // Every time the workspace goes empty (the chat recentres) is recorded.
    await page.evaluate(() => { window.__empties = 0; new MutationObserver(() => { if (document.querySelector('.fma-ws').dataset.content === 'empty') window.__empties++; }).observe(document.querySelector('.fma-ws'), { attributes: true, attributeFilter: ['data-content'] }); });
    const choices = (question) => ({ id: `q_${question}`, role: 'assistant', content: question, data: { renders: [{ type: 'reply_options', display: 'widget', prompt: question, suggested_replies: ['Yes', 'No'] }] } });

    // A question's options; a tap answers it while the reply is slow: the dots stand in, then the reply's widget opens.
    await reply(page, choices('Shingles?'));
    await send(page, 'Ask me.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="__choices"] .fmaf-choice');
    await page.evaluate(() => { window.__delay = 500; });
    await reply(page, { id: 'msg_p', role: 'assistant', content: 'Here are the photos.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', open: true }] } });
    await page.click('.fmaf-choice[data-fmaf-choice="0"]');
    const dots = page.locator('.fmaf-pane.fmaf-loading > .fma-msg.fma-typing[role="status"]');
    await dots.waitFor();
    assert.equal(await dots.locator('span').count(), 3, 'the assistant\'s three typing dots');
    // Centred where a widget draws (the pane's content box), not at the top as the chat's bubble sits (flex-start).
    const off = await page.evaluate(() => { const pane = document.querySelector('.fmaf-loading'), box = pane.getBoundingClientRect(), css = getComputedStyle(pane), dots = pane.firstElementChild.getBoundingClientRect();
      const px = (name) => parseFloat(css[name]) || 0;
      return [dots.x + dots.width / 2 - (box.x + px('paddingLeft') + (box.width - px('paddingLeft') - px('paddingRight')) / 2), dots.y + dots.height / 2 - (box.y + px('paddingTop') + (box.height - px('paddingTop') - px('paddingBottom')) / 2)]; });
    assert.ok(off.every((value) => Math.abs(value) < 2), `centred in the pane (${off})`);
    assert.equal(await page.evaluate(() => document.querySelector('.fma-ws').dataset.content), undefined, 'the widget side keeps its place');
    assert.deepEqual(await chips(page), ['Measurements'], 'the answered question left the header');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="photos"] .stub-platform');
    assert.equal(await page.locator('.fmaf-loading').count(), 0, 'the next widget replaces the dots');
    assert.deepEqual(await chips(page), ['Measurements', 'Photos*']);

    // A reply that opens nothing: the widget opened before shows again.
    await reply(page, choices('Gutters?'));
    await send(page, 'Ask again.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="__choices"] .fmaf-choice');
    await reply(page, { id: 'msg_t', role: 'assistant', content: 'Noted.', data: {} });
    await page.click('.fmaf-choice[data-fmaf-choice="1"]');
    await page.locator('.fmaf-loading').waitFor();
    await page.waitForFunction(() => !document.querySelector('.fmaf-loading'));
    assert.deepEqual(await shownPane(page), ['photos'], 'it falls back to the widget opened before');

    // One reply closes the widget shown and opens another: no empty side in between.
    await page.evaluate(() => { window.__delay = 0; });
    await reply(page, { id: 'msg_c', role: 'assistant', content: 'Here is the proposal.', data: { renders: [{ type: 'agentic_widget', widget: 'photos', close: true }, { type: 'agentic_widget', widget: 'preview', open: true }] } });
    await send(page, 'Done with the photos.');
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="preview"] .stub-preview');
    assert.deepEqual(await chips(page), ['Measurements', 'Preview*']);
    assert.equal(await page.evaluate(() => window.__empties), 0, 'the conversation never recentred');

    // With no reply on its way, a finished widget falls back as before (the one opened before, else the centred chat).
    await reply(page, { id: 'msg_x', role: 'assistant', content: 'Closed.', data: { renders: [{ type: 'agentic_widget', widget: 'preview', close: true }, { type: 'agentic_widget', widget: 'measurements', close: true }] } });
    await send(page, 'Close them.');
    await page.waitForFunction(() => document.querySelector('.fma-ws').dataset.content === 'empty');
    assert.equal(await page.locator('.fmaf-loading').count(), 0);
  });
});

test('a widget whose source file is missing says it is not available and the page stays responsive (GP-361)', async () => {
  await withPage({ width: 1400, height: 820 }, async (page) => {
    let loads = 0;
    // A file missing on dev answers with the portal page (a redirect to HTML), which still fires the script's load.
    await page.route(`${ORIGIN}/libraries/flows/agentic-order-widgets.js*`, (route) => { loads++; return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>portal</body></html>' }); });
    await page.route(`${ORIGIN}/v1/flows/organizations/org_1/agentic/proposal_generate/conversation`, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, thread: THREAD,
      flow: { ...FLOW, agent: { ...FLOW.agent, widgets: [...FLOW.agent.widgets, { id: 'order_type', label: 'Property type', source: 'report_order', config: { section: 'type' } }] } } }) }));
    await openInHost(page);
    await page.waitForSelector('.fmaf-pane[data-fmaf-pane="measurements"] .stub-measurements');
    await reply(page, { id: 'msg_o', role: 'assistant', content: 'What kind of property is it?', data: { renders: [{ type: 'agentic_widget', widget: 'order_type', open: true }] } });
    await send(page, 'Order a measurement report');
    await page.waitForFunction(() => /not available/.test(document.querySelector('.fmaf-pane[data-fmaf-pane="order_type"]')?.textContent || ''), null, { timeout: 5000 });
    // Before GP-361 it loaded once and mounted again without end, in microtasks: the page never answered again.
    const answered = await Promise.race([page.evaluate(() => 'yes'), new Promise((resolve) => setTimeout(() => resolve('hung'), 3000))]);
    assert.equal(answered, 'yes', 'the page still answers');
    assert.equal(loads, 1, 'the file was asked for once');
  });
});
