import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// The assistant's large view (docs/architecture/global-assistant.md "Large view"): a preview card or the Full Screen pill
// opens a modal with this conversation on the left and what the assistant built on the right; the X and Escape put the
// conversation back where it was, and a card further up the chat opens it again. It is an agentic workflow (GP-604): the
// workflow library's frame, title top left and X top right, no lines, the conversation centred until something shows.
const shots = new URL('../../../output/assistant-large-view-20261207/', import.meta.url);
const shot = (name) => new URL(name, shots).pathname.replace(/^\/(\w:)/, '$1');

test('a preview opens the large view beside the conversation, docks back, and the pill reopens it', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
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

    // Opened on nothing: the agentic workflow's frame, the conversation alone and centred, no lines.
    await page.evaluate(() => window.surface.openLarge('nothing'));
    await page.locator('.fma-large.is-open').waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fma-large-head')).paddingLeft === '32px', null, { timeout: 5000 });
    assert.equal((await page.locator('.fma-large .fmaf-titles h2').innerText()).trim(), 'FirstMate Assistant');
    const look = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const dialog = document.querySelector('.fma-large-dialog'), head = document.querySelector('.fma-large-head'), close = document.querySelector('[data-large-close]');
      const chat = document.querySelector('.fma-large-chat'), msgs = chat.querySelector('[data-fma=msgs]');
      return { headLine: getComputedStyle(head).borderBottomWidth, chatLine: getComputedStyle(chat).borderRightWidth, framed: dialog.classList.contains('fmaf'),
        closeRight: box(dialog).right - box(close).right, titleLeft: box(document.querySelector('.fma-large .fmaf-titles')).left - box(dialog).left,
        msgsCentre: (box(msgs).left + box(msgs).right) / 2 - (box(dialog).left + box(dialog).right) / 2, empty: document.querySelector('.fma-large-ws').dataset.content };
    });
    assert.ok(look.framed && look.headLine === '0px' && look.chatLine === '0px' && look.empty === 'empty', JSON.stringify(look));
    assert.ok(look.closeRight < 40 && look.titleLeft < 120 && Math.abs(look.msgsCentre) < 24, JSON.stringify(look));
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('large-empty.png') });
    await page.locator('[data-large-close]').click();
    assert.equal(await page.locator('.fma-large').count(), 0);

    // The card opens the large view on the workflow, editable, saving into the test draft; the conversation slides left.
    await card.click();
    await page.locator('.fma-large.is-open .stub-editor').waitFor();
    assert.equal(await page.locator('.fma-large-ws').getAttribute('data-content'), null);
    assert.deepEqual(await page.evaluate(() => window.mounted), [{ flowId: 'flow_closeout', testDraft: true, readOnly: false }]);
    assert.equal(await page.locator('.fma-large-chat [data-fma=msgs]').count(), 1, 'the conversation moved in');
    assert.equal(await page.locator('#dock .fma-drawer').count(), 0);
    assert.equal(await page.locator('[data-fma-large-open]').isVisible(), false, 'no pill in the large view');
    assert.match(await page.locator('.fma-large .fma-preview.is-active').innerText(), /Showing beside the conversation/);
    await page.waitForTimeout(400);
    const slid = await page.evaluate(() => [document.querySelector('.fma-large-chat'), document.querySelector('.fma-large-content')].map((el) => el.getBoundingClientRect().toJSON()));
    assert.ok(slid[0].right <= slid[1].left && slid[0].width < slid[1].width, JSON.stringify(slid));
    await page.screenshot({ path: shot('large-flow.png') });

    // In the large view the panel is a chip in the chat; it and the header's tabs switch what shows.
    await page.locator('.fma-large-chat [data-focus-panel=jobs_panel]').click();
    await page.locator('.fma-large-content .fma-panel-body').waitFor();
    assert.equal(await page.evaluate(() => window.destroyed), 1, 'the editor is put away');
    assert.equal(await page.locator('.fma-large-tab').count(), 2);
    await page.locator('.fma-large-tab', { hasText: 'Closeout' }).click();
    await page.locator('.fma-large-content .stub-editor').waitFor();

    // X: the conversation goes back where it was, with the pill.
    await page.locator('[data-large-close]').click();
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
    await page.locator('[data-large-close]').click();

    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
