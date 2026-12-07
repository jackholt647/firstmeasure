import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// The assistant's large view (docs/architecture/global-assistant.md "Large view"): a preview card or the Full Screen pill
// opens a modal with this conversation on the left and what the assistant built on the right; the X, the dock button and
// Escape put the conversation back where it was, and a card further up the chat opens it again.
const shots = new URL('../../../output/assistant-large-view-20261207/', import.meta.url);
const shot = (name) => new URL(name, shots).pathname.replace(/^\/(\w:)/, '$1');

test('a preview opens the large view beside the conversation, docks back, and the pill reopens it', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://assistant.test/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(`../../${p.slice(1)}`, import.meta.url)) });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body style="margin:0"><div id="dock" style="position:fixed;right:0;top:0;width:380px;height:860px;display:flex"></div></body></html>' });
    });
    await page.goto('https://assistant.test/');
    await page.evaluate(() => {
      window.__APP = { userOrgId: 'org' }; window.Portal = {};
      const thread = { id: 'main' };
      const panel = { type: 'panel', id: 'jobs_panel', title: 'Jobs this week', widgets: [{ type: 'visualization', kind: 'metrics', title: 'Jobs this week', metrics: [{ label: 'Sold', value: 3 }, { label: 'Lost', value: 1 }] }] };
      window.messages = [
        { id: 'u1', role: 'user', content: 'Build a closeout workflow' },
        { id: 'a1', role: 'assistant', content: 'I built it in test mode. I have a preview of it. Do you want to view it?', data: { renders: [{ type: 'preview', kind: 'flow', flow_id: 'flow_closeout', version: 2, title: 'Closeout', test: true }] } },
        { id: 'u2', role: 'user', content: 'How many jobs this week?' },
        { id: 'a2', role: 'assistant', content: 'Here they are.', data: { renders: [panel] } }
      ];
      window.AssistantAPI = { context: async () => ({ main_thread: thread, threads: [thread], agents: [], dashboard: [] }), thread: async () => ({ thread, messages: window.messages }) };
      // The flow editor stands in: what the large view asks of it is recorded.
      window.mounted = [];
      window.FirstMateFlows = {};
      window.FirstMateFlowEditor = { testDraft: true, mount(el, options) { window.mounted.push({ flowId: options.flowId, testDraft: options.testDraft, readOnly: options.readOnly }); el.innerHTML = `<div class="stub-editor">Editing ${options.flowId}</div>`; return { dirty: () => false, destroy() { window.destroyed = (window.destroyed || 0) + 1; } }; } };
    });
    for (const file of ['window-manager/window-manager.js', 'doc-markdown/firstmate-markdown.js', 'platform-assistant/platform-assistant.js']) await page.addScriptTag({ url: `/libraries/${file}` });
    await page.evaluate(() => { window.surface = PlatformAssistant.mountSurface(document.getElementById('dock'), {}); });

    // Docked: the preview card offers the workflow, the panel can open large, and the Full Screen pill is there.
    const card = page.locator('#dock .fma-preview');
    await card.waitFor();
    assert.match(await card.innerText(), /Closeout[\s\S]*I have a preview\. Do you want to view it\?[\s\S]*View/);
    const pill = page.locator('#dock [data-fma-large-open]');
    await pill.waitFor();
    assert.equal((await pill.innerText()).trim(), 'Full Screen');
    const pillColor = await pill.evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(pillColor, 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('#dock .fma-panel-large').count(), 1);
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: shot('docked.png') });

    // The card opens the large view on the workflow, editable, saving into the test draft.
    await card.click();
    await page.locator('.fma-large.is-open .stub-editor').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mounted), [{ flowId: 'flow_closeout', testDraft: true, readOnly: false }]);
    assert.equal(await page.locator('.fma-large-chat [data-fma=msgs]').count(), 1, 'the conversation moved in');
    assert.equal(await page.locator('#dock .fma-drawer').count(), 0);
    assert.equal(await page.locator('[data-fma-large-open]').isVisible(), false, 'no pill in the large view');
    const chatBox = await page.locator('.fma-large-chat').boundingBox(), contentBox = await page.locator('.fma-large-content').boundingBox();
    assert.ok(chatBox.x < contentBox.x && contentBox.width > chatBox.width, JSON.stringify({ chatBox, contentBox }));
    assert.match(await page.locator('.fma-large .fma-preview.is-active').innerText(), /Showing beside the conversation/);
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('large-flow.png') });

    // In the large view the panel is a chip in the chat; it and the header's tabs switch what shows.
    await page.locator('.fma-large-chat [data-focus-panel=jobs_panel]').click();
    await page.locator('.fma-large-content .fma-panel-body').waitFor();
    assert.equal(await page.evaluate(() => window.destroyed), 1, 'the editor is put away');
    assert.equal(await page.locator('.fma-large-tab').count(), 2);
    await page.locator('.fma-large-tab', { hasText: 'Closeout' }).click();
    await page.locator('.fma-large-content .stub-editor').waitFor();

    // Dock: the conversation goes back where it was, with the pill.
    await page.locator('[data-large-dock]').click();
    assert.equal(await page.locator('.fma-large').count(), 0, JSON.stringify(errors));
    await page.locator('#dock .fma-drawer [data-fma=msgs]').waitFor();
    assert.equal(await pill.isVisible(), true);

    // The pill opens it on the newest thing shown (the panel); Escape closes it.
    await pill.click();
    await page.locator('.fma-large-content .fma-panel-body').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.fma-large').count(), 0);
    // Scrolling back up: the card reopens the workflow; the X closes it too.
    await card.click();
    await page.locator('.fma-large .stub-editor').waitFor();
    await page.locator('[data-large-close]').click();
    assert.equal(await page.locator('.fma-large').count(), 0);
    assert.equal(await page.locator('#dock .fma-drawer').count(), 1);

    // A narrow page: what was built on top, the conversation under it (by the dialog's own width).
    await page.setViewportSize({ width: 640, height: 860 });
    await page.locator('#dock .fma-preview').click();
    await page.locator('.fma-large .stub-editor').waitFor();
    await page.waitForTimeout(300);
    const top = await page.locator('.fma-large-content').boundingBox(), under = await page.locator('.fma-large-chat').boundingBox();
    assert.ok(top.y < under.y && Math.abs(top.width - under.width) < 2, JSON.stringify({ top, under }));
    await page.screenshot({ path: shot('large-narrow.png') });
    await page.locator('[data-large-dock]').click();

    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
