// The template workspace (docs/architecture/document-templates.md): the Template Studio's template page drawn with the
// real studio, template editor, document editor, agentic flow player and assistant workspace, over stub APIs. The agent
// is beside the document with no card of its own and slides away; the document editor's open layout keeps every menu
// behind one button; the settings slide in and are closed; an edit is saved as the draft; a change from elsewhere arrives.
// Screenshots go to TEMPLATE_WORKSPACE_SHOTS when it is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.TEMPLATE_WORKSPACE_SHOTS || '';
const ORIGIN = 'http://fm.test';
const PUBLIC = new URL('../public/', import.meta.url);
const SCRIPTS = ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js', 'doc-markdown/firstmate-markdown.js',
  'editor-frame/editor-frame.js', 'doc-editor/firstmate-doc-editor.js', 'doc-widgets/widget-previews.js', 'doc-editor/sample-previews.js', 'doc-editor/widget-tray.js', 'visuals/find.js', 'visuals/library.js', 'visuals/picker.js', 'visual-editor/firstmate-visual-editor.js', 'platform-assistant/platform-assistant.js', 'flows/agentic.js',
  'apps/documents/template-editor.js', 'apps/documents/studio.js'];
// The page starts from the model's own blank document, so its regions are the ones the editor expects.
const PAGE_DOCUMENT = `((lines = 0, picture = false) => {
  const M = window.FMDocModel, doc = M.createDocument({ metadata: { document_type: 'proposal' } });
  doc.params = { customer_name: { type: 'string', label: 'Customer name' } };
  const text = (content, ref) => M.createNode('text', { anchor: 'flow', frame: { x: 0, y: 0, w: 516, h: 'auto', rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } }, props: { blocks: [{ id: M.generateId ? M.generateId('blk') : 'b' + Math.random(), type: 'paragraph', style_ref: ref || 'body', runs: [{ text: content }] }] } });
  const body = M.createNode('frame', { name: 'Body', frame: { x: 48, y: 72, w: 516, h: 660, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } }, props: { background: null, clip: false, flow: { direction: 'column', gap: 10, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'paginate', page_region: 'body', chain: { id: 'body', index: 0 } } });
  body.children = [text('Roof replacement proposal', 'h1'), text('We will remove the existing roof to the deck and install new architectural shingles.'), text('Work starts within two weeks of signing.'), ...Array.from({ length: lines }, (_, at) => text('Line ' + (at + 1) + ' of the work, as agreed with the homeowner.'))];
  if (picture) body.children.splice(2, 0, M.createNode('widget', { id: 'nd_picture', anchor: 'flow', frame: { x: 0, y: 0, w: 516, h: 160, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } }, props: { widget_id: 'fm.test', config: {} } }));
  doc.pages[0].children = [body];
  return doc;
})()`;
const FLOW = { id: 'template_edit', version: 1, name: 'Edit a template', icon: 'fa-pen-ruler', definition: { kind: 'agentic' },
  agent: { title: 'Template agent', icon: 'fa-pen-ruler', instructions: 'Edit the template.', open: 'template', subject: 'template', opening: [], widgets: [{ id: 'template', label: 'Template', icon: 'fa-file-lines', source: 'host', layout: 'padded' }] },
  steps: [{ id: 'edit', title: 'Edit the template' }] };
const THREAD = { id: 'thr_1', title: 'Template agent', updated_at: '2026-12-18T00:00:00Z' };
const MESSAGES = [{ id: 'm1', role: 'assistant', content: 'This is your roof proposal. What should change?', created_at: '2026-12-18T00:00:00Z', data: { source: 'agentic_flow_opening', flow_id: 'template_edit', renders: [] } }];

const PAGE = (options) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ''}<link id="fmdx-documents-css" rel="stylesheet" href="/libraries/apps/documents/documents.css">
<style>html,body{margin:0;height:100%;font-family:system-ui,Segoe UI,sans-serif;background:#f2f4f7;--primary:#b42318;--secondary:#202124}#studio{position:fixed;inset:0}</style><script>
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const server = window.__server = { template: { id: 'tpl_1', name: 'Roof Proposal', document_type: 'proposal', status: 'active', current_version: 3, revision: 7, department_ids: [], department_access: 'shared' }, published: null, draft: null, saves: [], publishes: [] };
  const editing = () => ({ ok: true, template: copy(server.template), definition: copy(server.draft || server.published), has_draft: !!server.draft, draft_behind: false, revision: server.template.revision, department_context: { show_selector: false, departments: [] } });
  const bump = () => { server.template.revision += 1; };
  const topics = {};
  window.__elsewhere = (change) => { const next = copy(server.draft || server.published); change(next); server.draft = next; bump(); topics['documents.template.tpl_1']?.({}); };
  window.PlatformRealtime = { subscribe: (org, topic, fn) => { topics[topic] = fn; return () => { delete topics[topic]; }; } };
  const caps = { 'documents.templates_studio': true, 'documents.designer_profile': true, 'documents.advanced_definition_editing': true, 'documents.agent': true, 'documents.esign': true, 'documents.payments': true };
  window.Portal = { appFlags: { current: () => ({}), has: () => true }, capabilities: { current: () => ({ effective_by_key: caps }), value: (key, fallback) => fallback }, ui: { showToast: (...args) => (window.__toasts ||= []).push(args) }, topbar: { hidePhoneSearch: (tab) => { (window.__searchHidden ||= []).push(tab); return () => window.__searchHidden.push('released:' + tab); } } };
  window.__APP = { userOrgId: 'org_1', orgName: 'Sample Roofing' };
  window.DocumentsAPI = {
    catalog: { get: async () => ({ widgets: [], types: [{ id: 'proposal', label: 'Proposal' }], themes: [], fonts: [], capabilities: caps }) },
    templates: {
      list: async () => ({ templates: [{ ...copy(server.template), has_draft: !!server.draft }], department_context: {} }), get: async () => ({ template: { ...copy(server.template), definition: copy(server.published) } }),
      editing: async () => editing(),
      saveDraft: async (org, id, body) => { if (body.expected_revision && body.expected_revision !== server.template.revision) throw Object.assign(new Error('conflict'), { status: 409 }); server.saves.push(body); server.draft = copy(body.definition); bump(); return editing(); },
      discardDraft: async () => { server.draft = null; bump(); return editing(); },
      publish: async (org, id, body) => { server.publishes.push(body); server.published = copy(body.definition); server.draft = null; server.template.current_version += 1; bump(); return { template: copy(server.template) }; },
      patch: async (org, id, patch) => { Object.assign(server.template, patch); bump(); return { template: copy(server.template) }; },
      versions: async () => ({ versions: [] })
    },
    widgets: { list: async () => ({ widgets: [], organization: { name: 'Sample Roofing', logo_url: '' } }), previews: async () => ({ results: [] }) },
    themes: { list: async () => ({ themes: [] }) }, workflows: { list: async () => ({ workflows: [] }) },
    folders: { list: async () => ({ folders: [{ id: 'docfld_marketing', key: 'marketing', label: 'Marketing', system: true }] }) }, tags: { list: async () => ({ tags: [] }) }
  };
  window.FirstMateEmbeddableApps = { registerApp: (app) => { window.studioApp = app; }, need: async (name) => window[name] };
  window.AssistantAPI = { context: async () => ({ main_thread: null, threads: [], agents: [], dashboard: [] }), thread: async () => ({ thread: ${JSON.stringify(THREAD)}, messages: ${JSON.stringify(MESSAGES)} }), send: async (...sent) => (window.__sent = JSON.stringify(sent), { assistant_message: ${JSON.stringify(MESSAGES[0])}, thread: ${JSON.stringify(THREAD)} }) };
  window.FirstMateWidgets = { registerDocumentWidget(){}, ready: Promise.resolve(), describe: async () => ({}), attachRenderer(){}, mount(){} };
  window.__agent = ${options.agent !== false};
</script>${SCRIPTS.map((file) => `<script src="/libraries/${file}"></script>`).join('')}</head><body><div id="studio"></div></body></html>`;

async function withStudio(options, run) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: options.viewport || { width: 1600, height: 1000 }, reducedMotion: options.motion ? 'no-preference' : 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== ORIGIN) return SHOTS && origin.includes('cdnjs') ? route.continue() : route.abort();
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE(options) });
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readFile(new URL(`.${pathname}`, PUBLIC), 'utf8').catch(() => '') });
      if (pathname.endsWith('/flows/template_edit')) return options.agent === false ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: { flow: FLOW } });
      if (pathname.endsWith('/conversation')) return route.fulfill({ json: { flow: FLOW, thread: THREAD, messages: MESSAGES, created: true } });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto(`${ORIGIN}/`);
    await page.evaluate(`window.__server.published = ${PAGE_DOCUMENT.replace(/\(\)$/, `(${options.lines || 0},${!!options.picture})`)}`);
    await page.evaluate(() => { window.handle = window.studioApp.mount({ root: document.querySelector('#studio'), orgId: 'org_1' }); });
    await page.locator('[data-card-id="tpl_1"] [data-card-open]').first().click();
    const shot = (name) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null;
    await page.locator('.fmde-shell-open .fmde-page, .fmde-shell-open [data-page-id]').first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(400);
    await run(page, { shot, errors });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
const box = (page, selector) => page.locator(selector).first().boundingBox();

test('the agent, the floating document, the toolbar, the one menu and the template settings', async () => {
  await withStudio({}, async (page, { shot }) => {
    await page.locator('.fma-ws-chat').waitFor();
    await shot('desktop');
    // The document floats: nothing behind it but the page.
    assert.equal(await page.locator('.fmde-canvas').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    const toolbar = await box(page, '.fmde-toolbar'), canvas = await box(page, '.fmde-canvas'), chat = await box(page, '.fma-ws-chat');
    assert.ok(toolbar.y + toolbar.height <= canvas.y + 1, 'the toolbar is above the document');
    assert.ok(Math.abs(toolbar.x + toolbar.width - (canvas.x + canvas.width)) < 30, 'and ends at the right edge with it');
    assert.ok(chat.x + chat.width < canvas.x);
    // Every menu the document menubar has, behind one button.
    await page.locator('.fmde-open-menu-btn').click();
    const names = await page.locator('.fmde-open-menu-list .fmde-menu-label').allInnerTexts();
    for (const name of ['File', 'Edit', 'View', 'Insert', 'Format', 'Tools', 'Help']) assert.ok(names.some((entry) => entry.trim() === name), `${name} is in the menu: ${names}`);
    // Publish shows its name in the row, so the menu does not say it twice.
    assert.ok(!names.some((entry) => entry.trim() === 'Publish'), 'a button named in the row is not in the menu');
    await page.locator('.fmde-open-menu-list .fmde-menu-item', { hasText: 'Insert' }).first().hover();
    await page.waitForTimeout(350);
    assert.ok(await page.locator('.fmde-menu').count() >= 2, 'a menu opens beside it');
    await shot('menu');
    await page.keyboard.press('Escape');
    // The template's own settings come in from the right, in one column, and go with their own close button.
    assert.equal(await page.locator('.fmde-tray').isVisible(), false, 'closed until something is clicked');
    await page.locator('.fmde-open-panel-btn').click();
    await page.locator('.fmde-tray .fmde-tray-title').waitFor();
    await page.waitForTimeout(400);
    await shot('template-settings');
    const tray = await box(page, '.fmde-tray');
    assert.ok(tray.x >= (await box(page, '.fmde-canvas')).x && tray.x + tray.width <= 1600 && tray.y + tray.height <= 1000);
    // No tabs on the right, and the only agent is the one on the left: the menu's agent item brings it up.
    assert.equal(await page.locator('.fmde-tray [role=tab],.fmde-rail-tab:visible').count(), 0);
    assert.doesNotMatch(await page.locator('.fmde-root').innerText(), /Data & behavior|Sample data/);
    // A page over the document leaves the agent in reach, its own way back beside the template's.
    await page.locator('[data-open-program]').click();
    await page.locator('.fmde-full').waitFor();
    await page.waitForTimeout(400);
    await shot('full');
    const leave = await box(page, '[data-fmaf-leave]'), back = await box(page, '.fmde-full-back'), agent = await box(page, '.fma-ws-chat'), card = await box(page, '.fmde-full-card');
    assert.ok(back.x >= leave.x + leave.width && back.x - (leave.x + leave.width) < 14 && Math.abs(back.y + back.height / 2 - (leave.y + leave.height / 2)) < 3, 'the two ways back are side by side');
    assert.ok(card.x >= agent.x + agent.width && card.x + card.width <= 1600, 'the page is beside the agent, not over it');
    assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.fma-ws-chat'), { x: agent.x + 40, y: agent.y + agent.height - 30 }), true);
    await page.locator('.fmde-full-back').click();
    await page.waitForTimeout(400);
    await page.locator('.fmde-tray .fmde-tray-x').last().click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fmde-tray').isVisible(), false);
    await page.evaluate(() => document.querySelector('.fmaf').parentElement.__fmAgenticFlow.setChatHidden(true));
    await page.locator('.fma-ws[data-chat=hidden]').waitFor();
    await page.locator('.fmde-open-menu-btn').click();
    await page.locator('.fmde-open-menu-list .fmde-menu-item', { hasText: 'Tools' }).first().hover();
    await page.locator('.fmde-menu-item', { hasText: 'Document Agent' }).click();
    await page.waitForFunction(() => document.querySelector('.fma-ws')?.dataset.chat !== 'hidden');
    // Preview is the document alone.
    await page.locator('.fmde-modebtn', { hasText: 'Preview' }).click();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.fmde-open-panel-btn').isVisible(), false);
    await shot('preview');
  });
});

test('what is selected goes with what is said, so "make this bigger" is about it', async () => {
  await withStudio({}, async (page) => {
    await page.locator('.fma-ws-chat').waitFor();
    const text = page.locator('.fmde-stage .fmdoc-text[data-node-id]:not([data-node-id^=fmde_doc_])').first(), id = await text.getAttribute('data-node-id'), words = (await text.innerText()).replace(/\s+/g, ' ').trim();
    const say = async (message) => {
      await page.evaluate(() => { window.__sent = null; });
      const composer = page.locator('.fma-ws-chat textarea, .fma-ws-chat [contenteditable=true]').first();
      await composer.click(); await composer.fill(message); await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.__sent);
      return page.evaluate(() => window.__sent);
    };
    assert.doesNotMatch(await say('hello'), /selected_id/, 'nothing is selected yet');
    await text.click();
    const sent = await say('make this bigger');
    assert.match(sent, new RegExp(`"selected_id":"${id}`));
    assert.match(sent, /"selected_kind":"text"/);
    assert.ok(sent.includes(`"selected_name":${JSON.stringify(words.slice(0, 80)).slice(0, -1)}`), `${words}: ${sent.slice(0, 900)}`);
  });
});

test('the header is its own row: opening, closing and resizing the agent moves nothing in it, and nothing is drawn again', async () => {
  for (const width of [2000, 1600, 1180]) await withStudio({ motion: true, viewport: { width, height: 1000 } }, async (page, { shot }) => {
    await page.locator('.efr-name').waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.fmaf-agent-show,.fmaf-agent-hide').count(), 0, 'the top bar has the one agent button');
    assert.equal(await page.locator('.fmaf-lead .fmaf-titles').isVisible(), false, 'no title for the agent');
    await page.evaluate(() => {
      window.__kept = ['.fmdx-shell', '.fmaf', '.fmaf-lead', '[data-fmaf-leave]', '.fmde-root', '.fmde-canvas', '.efr-head', '.fma-msgs'].map((selector) => [selector, document.querySelector(selector)]);
      window.__moved = [];
      new MutationObserver((list) => { for (const entry of list) for (const node of [...entry.addedNodes, ...entry.removedNodes]) if (node.nodeType === 1 && window.__kept.some(([, kept]) => node === kept || node.contains(kept))) window.__moved.push(node.className); }).observe(document.body, { childList: true, subtree: true });
      window.__toggle = (hidden) => document.querySelector('.fmaf').parentElement.__fmAgenticFlow.setChatHidden(hidden);
      window.__look = () => Object.fromEntries([['back', '[data-fmaf-leave]'], ['name', '.efr-name'], ['status', '[data-editor-state]'], ['publish', '[data-editor-action=publish]'], ['toolbar', '.fmde-toolbar'], ['menu', '.fmde-open-menu-btn'], ['panel', '.fmde-open-panel-btn']]
        .map(([id, selector]) => { const r = document.querySelector(selector).getBoundingClientRect(); return [id, [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10)]; }));
      // Every frame of `ms`, whatever moves the agent: the header as it was.
      window.__watch = (ms) => { const first = JSON.stringify(window.__look()), until = performance.now() + ms; window.__strayed = []; return new Promise((done) => { const step = () => { const now = JSON.stringify(window.__look()); if (now !== first) window.__strayed.push(now); if (performance.now() < until) requestAnimationFrame(step); else done(window.__strayed.slice(0, 2)); }; step(); }); };
    });
    const at = await page.evaluate(() => window.__look());
    const right = (id) => at[id][0] + at[id][2], middle = (id) => at[id][1] + at[id][3] / 2;
    assert.ok(at.name[0] >= right('back') && at.name[0] - right('back') < 44, 'the name follows the way back and its icon');
    assert.ok(at.status[0] >= right('name') && at.status[0] - right('name') < 14, 'and its state follows the name');
    assert.ok(Math.abs(middle('back') - middle('name')) < 2 && Math.abs(middle('name') - middle('status')) < 2, 'on one line');
    assert.ok(await page.locator('.efr-name').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the name is whole');
    assert.ok(at.publish[0] > right('panel') && right('toolbar') - right('publish') < 10, 'the toolbar ends with the settings and Publish');
    assert.ok(Math.abs(middle('publish') - middle('menu')) < 2, 'all on one line');
    const bottom = at.toolbar[1] + at.toolbar[3];
    for (const panel of ['as it opened', 'the other way']) {
      if (panel !== 'as it opened') { await page.locator('.fmde-open-panel-btn').click(); await page.waitForTimeout(500); assert.deepEqual(await page.evaluate(() => window.__look()), at, 'the panel moves nothing in the header'); }
      const note = `${width}, panel ${panel}`;
      assert.deepEqual(await page.evaluate(() => { const wide = []; for (let el = document.querySelector('.fmde-body'); el && el !== document.body; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) wide.push(el.className); return wide; }), [], `no sideways scrollbar (${note})`);
      await page.locator('.fmde-canvas').evaluate((el) => { el.scrollTop = 60; });
      await page.waitForTimeout(100);
      const chat = await box(page, '.fma-ws-chat'), split = await box(page, '.fma-ws>.fma-split');
      assert.ok(chat.y >= bottom && split.y >= bottom, `the agent and the divider start under the header (${note})`);
      assert.ok((await box(page, '.fmde-body')).x >= chat.x + chat.width, `the document is beside the agent (${note})`);
      let strayed = page.evaluate(() => window.__watch(900));
      await page.evaluate(() => window.__toggle(true));
      assert.deepEqual(await strayed, [], `closing (${note})`);
      assert.ok((await box(page, '.fmde-body')).x < chat.width, 'the document takes the room');
      await shot(`agent-closed-${width}${panel === 'as it opened' ? '' : '-panel'}`);
      strayed = page.evaluate(() => window.__watch(900));
      await page.evaluate(() => window.__toggle(false));
      assert.deepEqual(await strayed, [], `opening (${note})`);
      assert.ok(Math.abs(await page.locator('.fmde-canvas').evaluate((el) => el.scrollTop) - 60) <= 2, 'scrolled where it was');
      await shot(`agent-open-${width}${panel === 'as it opened' ? '' : '-panel'}`);
      // The divider, dragged there and back.
      strayed = page.evaluate(() => window.__watch(1200));
      const grip = { x: split.x + split.width / 2, y: split.y + split.height / 2 };
      await page.mouse.move(grip.x, grip.y); await page.mouse.down();
      await page.mouse.move(grip.x + 160, grip.y, { steps: 8 });
      await page.waitForTimeout(250);
      const wider = await box(page, '.fma-ws-chat'), body = await box(page, '.fmde-body');
      assert.ok(wider.width > chat.width + 60, `it drags (${note})`);
      assert.ok(Math.abs(body.x - (wider.x + wider.width + 20)) < 3, `and the document follows it (${note})`);
      await shot(`agent-dragging-${width}`);
      await page.mouse.move(grip.x, grip.y, { steps: 8 }); await page.mouse.up();
      assert.deepEqual(await strayed, [], `dragging (${note})`);
      await page.waitForTimeout(300);
    }
    // The header is the name's to click, over where the agent is.
    await page.locator('.efr-name').click();
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'efr-name');
    assert.deepEqual(await page.evaluate(() => window.__moved), []);
    assert.ok(await page.evaluate(() => window.__kept.every(([, node]) => node?.isConnected)));
  });
});

test('the size control is the same in every mode, keeps its size between them, and gives way last', async () => {
  for (const width of [2000, 1440, 1180]) await withStudio({ viewport: { width, height: 1000 } }, async (page, { shot }) => {
    await page.locator('.efr-name').waitFor();
    await page.waitForTimeout(500);
    const control = () => page.evaluate(() => [...document.querySelectorAll('.fmde-editor-zoom > *')].filter((el) => el.offsetParent).map((el) => el.classList.contains('fmde-zoom-label') ? el.textContent : el.title));
    const size = () => page.locator('.fmde-zoom-label').innerText();
    const drawn = () => page.evaluate(() => { const el = [...document.querySelectorAll('.fmde-canvas .fmdoc-page')].find((entry) => entry.offsetParent); return Math.round(el.getBoundingClientRect().width / el.offsetWidth * 100); });
    const modes = await page.locator('.fmde-modebtn').allInnerTexts();
    assert.equal(modes.length, 3);
    let first = null;
    for (const mode of modes) {
      await page.locator('.fmde-modebtn', { hasText: mode.trim() }).click();
      await page.waitForTimeout(400);
      await shot(`toolbar-${mode.trim().toLowerCase()}-${width}`);
      const now = await control();
      assert.equal(now.length, 4, `${mode} at ${width}: ${now}`);
      first = first || now;
      // Fit is fitted to each mode's own room (Visual has its tools beside the page), so only the size may differ.
      assert.deepEqual(now.map((text) => /%/.test(text) ? '%' : text), first.map((text) => /%/.test(text) ? '%' : text), `${mode} at ${width}`);
      assert.equal(await page.locator('[data-ch-zoom]:visible').count(), 0, 'and there is no other');
      const bar = await box(page, '.fmde-toolbar'), publish = await box(page, '[data-editor-action=publish]');
      assert.ok(publish.x + publish.width <= bar.x + bar.width && bar.x + bar.width - publish.x - publish.width < 10, 'Publish is last');
      assert.ok(await page.locator('.fmde-toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `nothing is cut off (${mode} at ${width})`);
    }
    const before = parseInt(await size(), 10);
    await page.locator('.fmde-editor-zoom > *').nth(2).click(); await page.waitForTimeout(400);
    const chosen = parseInt(await size(), 10);
    assert.ok(chosen > before);
    for (const mode of modes) {
      await page.locator('.fmde-modebtn', { hasText: mode.trim() }).click();
      await page.waitForTimeout(400);
      assert.equal(parseInt(await size(), 10), chosen, `${mode} keeps the size`);
      assert.ok(Math.abs(await drawn() - chosen) <= 1, `${mode} is drawn at it`);
    }
  });
});

test('the document moves and changes size as one with what opens beside it, to the last frame', async () => {
  for (const width of [1440, 2000]) await withStudio({ motion: true, lines: 90, viewport: { width, height: 1000 } }, async (page) => {
    await page.locator('.efr-name').waitFor();
    await page.waitForTimeout(800);
    // At 2000 the page is whole size either way and only moves; at 1440 it changes size too.
    const sizes = width === 1440;
    await page.evaluate(() => {
      window.__sheet = () => { const page = document.querySelector('.fmde-canvas .fmdoc-page').getBoundingClientRect(), tray = document.querySelector('.fmde-inspector').getBoundingClientRect(); return { x: page.left, w: page.width, y: page.top, tray: tray.left, t: Number(document.timeline.currentTime) }; };
      window.__film = (act, ms = 700) => new Promise((done) => { const frames = [window.__sheet()]; act(); const until = performance.now() + ms; /* read once the frame is out: what was painted */ const step = () => setTimeout(() => { frames.push(window.__sheet()); if (performance.now() < until) requestAnimationFrame(step); else done(frames); }); requestAnimationFrame(step); });
      window.__agent = (hidden) => document.querySelector('.fmaf').parentElement.__fmAgenticFlow.setChatHidden(hidden);
    });
    const press = (selector) => page.evaluate((what) => window.__film(() => document.querySelector(what).click()), selector);
    const smooth = (frames, what, withTray) => {
      const a = frames[0], b = frames.at(-1), by = Math.abs(b.w - a.w) > 15 ? 'w' : 'x', far = b[by] - a[by];
      if (withTray) assert.equal(by, sizes ? 'w' : 'x', `${what} at ${width}: ${JSON.stringify(a)} to ${JSON.stringify(b)}`);
      assert.ok(Math.abs(far) > 15, `${what}: it moves (${JSON.stringify(a)} to ${JSON.stringify(b)})`);
      const parts = frames.map((f) => (f[by] - a[by]) / far);
      parts.forEach((part, at) => {
        if (!at) return;
        const step = part - parts[at - 1], time = Math.max(17, frames[at].t - frames[at - 1].t);
        assert.ok(step >= -0.004, `${what}: never back (frame ${at}: ${part})`);
        assert.ok(step <= time / 280 * 4 + 0.06, `${what}: no jump (frame ${at}: ${step.toFixed(3)} in ${time.toFixed(0)} ms)`);
        const placed = Math.abs(b.x - a.x) > 20 ? (frames[at].x - a.x) / (b.x - a.x) : part;
        assert.ok(Math.abs(placed - part) < 0.02, `${what}: place and size together (frame ${at}: ${placed} and ${part})`);
        if (withTray) assert.ok(Math.abs((frames[at].tray - a.tray) / (b.tray - a.tray) - part) < 0.02, `${what}: and with the tray (frame ${at})`);
      });
      const moving = parts.findIndex((part) => part > 0.9995);
      assert.ok(1 - parts[moving - 1] < 0.1, `${what}: it arrives gently (${parts[moving - 1]})`);
      assert.ok(parts.filter((part) => part > 0.02 && part < 0.98).length >= 4, `${what}: it is a motion`);
    };
    // The page's first click also starts the assistant's sounds; the motion itself is drawn off the main thread.
    await press('.fmde-open-panel-btn'); await press('.fmde-tray .fmde-tray-x');
    smooth(await press('.fmde-open-panel-btn'), 'the tray opens', true);
    smooth(await press('.fmde-tray .fmde-tray-x'), 'the tray closes', true);
    smooth(await page.evaluate(() => window.__film(() => window.__agent(true))), 'the agent closes');
    smooth(await page.evaluate(() => window.__film(() => window.__agent(false))), 'the agent opens');
    // What is read stays where it is read.
    await page.locator('.fmde-canvas').evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
    await page.waitForTimeout(200);
    const reading = () => page.evaluate(() => { const view = document.querySelector('.fmde-canvas').getBoundingClientRect(); const sheet = [...document.querySelectorAll('.fmde-canvas .fmdoc-page')].find((el) => el.getBoundingClientRect().bottom > view.top + 8).getBoundingClientRect(); return (view.top - sheet.top) / sheet.height; });
    const place = await reading();
    smooth(await press('.fmde-open-panel-btn'), 'the tray opens, half way down', true);
    assert.ok(Math.abs(await reading() - place) < 0.02, `the same words are at the top (${place} and ${await reading()})`);
    // Turned round on the way: from where it is, back to where it was.
    const turned = await page.evaluate(() => window.__film(() => { document.querySelector('.fmde-tray .fmde-tray-x').click(); setTimeout(() => document.querySelector('.fmde-open-panel-btn').click(), 90); }, 800));
    const by = sizes ? 'w' : 'x';
    assert.ok(Math.max(...turned.map((f) => Math.abs(f[by] - turned[0][by]))) > 10);
    turned.forEach((f, at) => { if (at) assert.ok(Math.abs(f[by] - turned[at - 1][by]) <= (Math.max(17, f.t - turned[at - 1].t) / 280 * 4 + 0.1) * 250, `turning round does not jump (frame ${at})`); });
    assert.ok(Math.abs(turned.at(-1).w - turned[0].w) < 1 && Math.abs(turned.at(-1).x - turned[0].x) < 1);
    if (sizes) {
      const size = (at) => page.evaluate((n) => window.__film(() => document.querySelectorAll('.fmde-editor-zoom > *')[n].click()), at);
      smooth(await size(0), 'Smaller');
      smooth(await size(3), 'Fit');
    }
    // A size someone chose is theirs: the tray moves the document, never its size.
    await page.evaluate(() => document.querySelectorAll('.fmde-editor-zoom > *')[0].click());
    await page.waitForTimeout(500);
    const kept = await press('.fmde-tray .fmde-tray-x');
    assert.ok(kept.every((f) => Math.abs(f.w - kept[0].w) < 0.5), 'the chosen size stays');
    assert.equal(await page.locator('.fmde-gliding').count(), 0);
    assert.deepEqual(await page.locator('.fmde-canvas').evaluate((el) => [el.style.marginLeft, el.style.paddingRight, el.querySelectorAll('.fmde-glide-floor').length]), ['', '', 0], 'nothing is left behind');
  });
  await withStudio({ viewport: { width: 2000, height: 1000 } }, async (page) => {
    await page.locator('.efr-name').waitFor();
    await page.waitForTimeout(500);
    await page.locator('.fmde-open-panel-btn').click();
    assert.equal(await page.locator('.fmde-gliding').count(), 0, 'less motion: it is simply there');
  });
});

test('however the window changes while it moves, the document ends fitted and the frame stays on its item', async () => {
  await withStudio({ motion: true, lines: 60, picture: true, viewport: { width: 1900, height: 1000 } }, async (page) => {
    await page.waitForTimeout(500);
    await page.locator('.fmde-canvas [data-node-id="nd_picture"]').first().click();
    const at = () => page.evaluate(() => { const r = (sel) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? [b.x, b.y, b.width, b.height].map(Math.round) : null; }; return { frame: r('.fmde-doc-object-chrome'), item: r('.fmde-canvas [data-node-id="nd_picture"]'), page: r('.fmde-canvas .fmdoc-page'), room: r('.fmde-canvas') }; });
    const near = (a, b, why) => a.forEach((value, n) => assert.ok(Math.abs(value - b[n]) <= 2, `${why}: ${a} / ${b}`));
    await page.waitForTimeout(150); // still on its way beside the tray
    const first = {};
    for (const [from, to] of [[1900, 1100], [1100, 1900], [1900, 1280], [1280, 1900]]) {
      // The second change lands while the document is moving for the first.
      await page.setViewportSize({ width: from === 1900 ? to + 200 : to - 300, height: 1000 }); await page.locator('.fmde-gliding').waitFor({ state: 'attached', timeout: 3000 });
      await page.setViewportSize({ width: to, height: 1000 });
      await page.waitForTimeout(1300);
      const now = await at();
      assert.ok(now.frame && now.item, `selected at ${to}`);
      near(now.frame, now.item, `${from} to ${to}, the frame`);
      if (first[to]) near(now.page, first[to], `${from} to ${to}, the page`); else first[to] = now.page;
    }
  });
});

test('an edit is saved as the draft, published on Publish, and a change from elsewhere is drawn', async () => {
  await withStudio({}, async (page) => {
    assert.equal(await page.evaluate(() => window.__server.saves.length), 0);
    await page.evaluate(() => window.__elsewhere((doc) => { doc.pages[0].children[0].children[2].props.blocks[0].runs[0].text = 'Work starts on Monday.'; }));
    await page.locator('.fmde-canvas', { hasText: 'Work starts on Monday.' }).waitFor();
    await page.locator('[data-editor-state][data-state=draft]').waitFor();
    await page.locator('.fmde-canvas').getByText('Work starts on Monday.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Weather permitting.');
    // Its own autosave can come while the words are still typed: none of them may be lost.
    await page.waitForFunction(() => /Weather permitting\./.test(JSON.stringify(window.__server.draft)));
    assert.match(await page.evaluate(() => JSON.stringify(window.__server.draft)), /Weather permitting/);
    await page.locator('[data-editor-action=publish]:not([disabled])').click();
    await page.waitForFunction(() => window.__server.publishes.length === 1);
    await page.locator('[data-editor-state][data-state=published]').waitFor();
    assert.match(await page.evaluate(() => JSON.stringify(window.__server.published)), /Weather permitting/);
  });
});

test("a template's rules for its documents never stop whoever edits the template, and a new page comes into view", async () => {
  await withStudio({}, async (page) => {
    await page.evaluate(() => window.__elsewhere((doc) => { doc.edit_policy = { base_profile: 'inline', max_profile: 'fill', features: { page_manage: false, widget_insert: [] }, unlock: { allowed: false } }; doc.pages[0].children[0].children[2].props.blocks[0].runs[0].text = 'With its rules.'; }));
    await page.locator('.fmde-canvas', { hasText: 'With its rules.' }).waitFor();
    await page.locator('.fmde-modebtn', { hasText: 'Visual' }).click();
    const before = await page.locator('.fmde-stage .fmdoc-page').count();
    if (!await page.locator('[data-ch-page-new]').isVisible()) await page.locator('button', { hasText: /Pages/ }).last().click();
    await page.locator('[data-ch-page-new]').click();
    await page.waitForFunction((count) => { const pages = document.querySelectorAll('.fmde-stage .fmdoc-page'), box = pages[pages.length - 1].getBoundingClientRect(); return pages.length > count && box.top < innerHeight / 2; }, before);
  });
});

test('a phone has Doc and Visual, Publish is its icon, and it asks before publishing (GP-686)', async () => {
  await withStudio({ viewport: { width: 433, height: 870 } }, async (page) => {
    await page.evaluate(() => { window.__asked = []; window.PlatformUI = { confirm: (message, options) => { window.__asked.push(options.title); return Promise.resolve(window.__answer); } }; });
    assert.deepEqual(await page.locator('.fmde-modebtn').allTextContents(), ['Doc', 'Visual'], 'no Preview on a phone');
    const publish = page.locator('[data-editor-action=publish]');
    assert.equal(await publish.locator('span').evaluate((span) => getComputedStyle(span).display), 'none', 'Publish is its icon alone');
    assert.equal(await publish.getAttribute('aria-label'), 'Publish');
    assert.ok((await box(page, '[data-editor-action=publish]')).width <= 36);
    await page.evaluate(() => window.__elsewhere((doc) => { doc.pages[0].children[0].children[2].props.blocks[0].runs[0].text = 'Work starts on Monday.'; }));
    await page.locator('[data-editor-state][data-state=draft]').waitFor();
    await page.evaluate(() => { window.__answer = false; });
    await page.locator('[data-editor-action=publish]:not([disabled])').click();
    await page.waitForFunction(() => window.__asked.length === 1);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__server.publishes.length), 0, 'Not yet publishes nothing');
    await page.evaluate(() => { window.__answer = true; });
    await page.locator('[data-editor-action=publish]:not([disabled])').click();
    await page.waitForFunction(() => window.__server.publishes.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__asked), ['Publish this template?', 'Publish this template?']);
  });
  await withStudio({ viewport: { width: 1440, height: 900 } }, async (page) => {
    assert.deepEqual(await page.locator('.fmde-modebtn').allTextContents(), ['Doc', 'Visual', 'Preview'], 'a desktop keeps Preview');
  });
});

test('without the agent the editor fills the page with its way back', async () => {
  await withStudio({ agent: false, viewport: { width: 1180, height: 800 } }, async (page, { shot }) => {
    assert.equal(await page.locator('.fma-ws-chat').count(), 0);
    await shot('solo');
    await page.locator('[data-editor-back]').click();
    await page.locator('[data-card-id="tpl_1"]').waitFor();
  });
});

test('narrow and phone widths: the settings come over the document and nothing overflows', async () => {
  for (const [width, height, name] of [[1280, 800, 'laptop'], [960, 800, 'narrow'], [375, 812, 'phone']]) {
    await withStudio({ agent: width === 375 ? false : undefined, viewport: { width, height } }, async (page, { shot }) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`);
      const root = await box(page, '.fmde-shell-open'), toolbar = await box(page, '.fmde-toolbar');
      assert.ok(toolbar.x >= root.x - 1 && toolbar.x + toolbar.width <= root.x + root.width + 1, `the toolbar fits at ${width}`);
      await shot(name);
      if (width === 1280) return;
      await page.locator('.fmde-open-panel-btn').click();
      await page.waitForTimeout(400);
      const panel = await box(page, '.fmde-tray');
      assert.ok(panel.x >= root.x - 1 && panel.x + panel.width <= root.x + root.width + 1);
      await shot(`${name}-panel`);
      await page.locator('.fmde-open-menu-btn').click();
      await page.locator('.fmde-open-menu-list .fmde-menu-item', { hasText: 'Format' }).first().click();
      await page.waitForTimeout(200);
      await shot(`${name}-menu`);
    });
  }
});

test('a phone opens on the document, and the workspace is drawn again when the width changes', async () => {
  await withStudio({ viewport: { width: 375, height: 812 } }, async (page, { shot }) => {
    await page.locator('.fmaf.is-phone[data-view=pane] .fmde-canvas').waitFor();
    await page.waitForTimeout(600);
    assert.ok((await box(page, '.fmde-canvas')).height > 380, 'the document has the height');
    await shot('phone-agent');
    // GP-685: one row: the way back, the name and a short version in the workspace's title; no header search.
    const title = page.locator('.fmaf.is-phone>.fmaf-head .fmaf-titles.efr-titled');
    assert.equal(await title.locator('.efr-name').inputValue(), 'Roof Proposal');
    assert.equal(await page.locator('.efr-name').count(), 1, 'the name is drawn once');
    assert.equal(await title.locator('h2').isVisible(), false, 'the flow title gives way to the name');
    assert.equal((await title.locator('.efr-chip').innerText()).trim(), 'V3');
    assert.ok((await box(page, '.fmaf.is-phone>.fmaf-head')).height <= 60, 'the title row stays one row');
    assert.equal(await page.locator('.efr-pop.is-open').count(), 0);
    await title.locator('.efr-chip').click();
    assert.match(await page.locator('.efr-pop').innerText(), /Version 3 is in use/);
    await page.mouse.click(200, 600);
    assert.equal(await page.locator('.efr-pop.is-open').count(), 0, 'a tap elsewhere closes the state');
    assert.deepEqual(await page.evaluate(() => window.__searchHidden), ['documents_studio']);
    await page.locator('[data-fmaf-view="chat"]').click();
    await page.locator('.fmaf[data-view=chat]').waitFor();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('.fmaf.is-canvas .fmde-canvas').waitFor();
    assert.equal(await page.locator('.fmaf.is-phone').count(), 0);
    assert.equal(await page.locator('.efr-titled').count(), 0, 'a desktop keeps the name in its own row');
    assert.equal(await page.locator('.efr-head.is-compact').count(), 0);
  });
});
