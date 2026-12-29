import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// The assistant as a page (docs/architecture/global-assistant.md "As a page", GP-770): a new conversation each time, the
// question and the message box in the middle, what a reply shows beside it at the width its widget asks for, one chip per
// thing shown, and no way to close or enlarge it.
const libraries = new URL('../../', import.meta.url);
const settle = (page) => page.waitForTimeout(520);

async function open(width, height) {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
  const page = await browser.newPage({ viewport: { width, height } }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://assistant.test/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(p.slice(1), libraries)) });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body style="margin:0;display:flex;flex-direction:column;height:100vh"><div id="mainPanels" style="flex:1;min-height:0;display:flex"><div id="tab_crm" class="fm-tabpanel active" style="flex:1;min-width:0;display:flex;flex-direction:column"><div id="tabs" class="fma-page-tabs"></div><div id="view" style="flex:1;min-height:0;display:flex"></div></div></div></body></html>' });
  });
  page.setDefaultTimeout(8000);
  await page.goto('https://assistant.test/');
  await page.evaluate(() => {
    window.__APP = { userOrgId: 'org' }; window.Portal = {};
    const widget = (id, title) => ({ type: 'panel', id: `panel_${id}`, title, widgets: [{ type: 'platform_widget', title, widget: { id, version: '1', target: {}, config: {} } }] });
    const old = [{ id: 'o1', role: 'user', content: 'Who owes us?' }, { id: 'o2', role: 'assistant', content: 'Two customers.', data: { renders: [widget('small', 'Unpaid')] } }];
    window.calls = { created: 0, contexts: [] };
    window.replies = { small: widget('small', 'To-dos'), big: widget('big', 'Automations') };
    window.AssistantAPI = {
      context: async () => ({ main_thread: { id: 'main' }, threads: [{ id: 'main' }, { id: 'old', title: 'Who owes us?' }], agents: [], dashboard: [] }),
      thread: async (org, id) => ({ thread: { id }, messages: id === 'old' ? old : id === 'main' ? [{ id: 'm1', role: 'assistant', content: 'Main thread' }] : (window.sent || []) }),
      createThread: async () => { window.calls.created++; window.sent = []; return { thread: { id: `new_${window.calls.created}` } }; },
      send: async (org, id, body) => {
        window.calls.contexts.push(body.ui_context);
        const text = body.message || body.content || body.text || '', render = window.replies[text];
        window.sent = [...window.sent, { id: `u${window.sent.length}`, role: 'user', content: text }, { id: `a${window.sent.length}`, role: 'assistant', content: 'Here you go.', data: { status: 'success', suggested_replies: ['Only today'], renders: render ? [render] : [] } }];
        return { thread: { id, title: 'New' }, user_message: window.sent.at(-2), assistant_message: window.sent.at(-1), actions: [], changes: [] };
      }
    };
    window.FirstMateWidgets = {
      describe: async (id) => ({ id, sizing: { mode: 'fill', ...(id === 'big' ? { room: 'wide' } : {}) } }),
      presentationHtml: (renders) => renders.map((render) => `<div class="stub-widget" style="height:200px;background:#eee">${render.widget.id}</div>`).join(''),
      visibleInstances: () => []
    };
  });
  for (const file of ['window-manager/window-manager.js', 'doc-markdown/firstmate-markdown.js', 'platform-assistant/platform-assistant.js']) await page.addScriptTag({ url: `/libraries/${file}` });
  await page.evaluate(() => {
    const view = document.getElementById('view');
    window.surface = PlatformAssistant.mountSurface(view, { page: { tabs: document.getElementById('tabs') }, getContext: () => ({ surface: 'global', assistant_view: true }) });
    PlatformAssistant.dock.host(view, { tray: true, isOpen: () => true, toggle() {}, focus: () => window.surface.focusInput() });
  });
  await page.locator('.fma-page-hi').waitFor();
  return { browser, page, errors };
}
const box = (page, selector) => page.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; });
const say = async (page, text) => {
  const before = await page.locator('#view .fma-msg.assistant').count();
  await page.locator('#view [data-fma=input]').fill(text);
  await page.keyboard.press('Enter');
  await page.waitForFunction((count) => document.querySelectorAll('#view .fma-msg.assistant').length > count && !document.querySelector('#view .fma-typing'), before);
  await settle(page);
};

test('the assistant as a page: new each time, centred, and what it shows gets the room it needs', async () => {
  const { browser, page, errors } = await open(1440, 860);
  try {
    // A new conversation, not the main thread, and nothing made until something is said.
    assert.equal(await page.locator('.fma-page-hi').innerText(), 'What do you want to do today?');
    assert.equal(await page.locator('#view .fma-msg').count(), 0);
    assert.equal(await page.evaluate(() => window.calls.created), 0);
    // Always on and as large as it gets: no Full Screen, close or window buttons; close, toggle and Escape leave it.
    assert.equal(await page.locator('#view [data-fma-large-open]:visible, #view [data-large-close], #view .fm-window-controls').count(), 0);
    await page.evaluate(() => { window.surface.close(); window.surface.toggle(); window.surface.dockLarge(); });
    await page.locator('#view [data-fma=input]').press('Escape');
    assert.ok(await page.locator('.fma-page-hi').isVisible());
    // The box is in the middle, wide, with the starters under it.
    await settle(page);
    let shell = await box(page, '#view .fma-compose-shell');
    assert.ok(Math.abs(shell.x + shell.w / 2 - 720) < 4 && shell.w > 760, `centred and wide: ${JSON.stringify(shell)}`);
    assert.ok(shell.bottom < 600, 'the box starts in the middle');
    const starter = await box(page, '#view .fma-page-starters button');
    assert.ok(starter.y > shell.bottom, 'the starters are under the box');

    // A plain answer keeps the conversation centred; the box is at the bottom.
    await say(page, 'hello');
    assert.equal(await page.evaluate(() => window.calls.created), 1);
    assert.equal(await page.evaluate(() => window.calls.contexts[0].assistant_view), true);
    shell = await box(page, '#view .fma-compose-shell');
    assert.ok(Math.abs(shell.x + shell.w / 2 - 720) < 4 && shell.bottom > 800, `${JSON.stringify(shell)}`);
    assert.equal(await page.locator('.fma-page-starters').isVisible(), false);

    // A widget opens beside it with a bit less than half; one that needs the room leaves the conversation a column.
    await say(page, 'small');
    const small = await box(page, '#view .stub-widget');
    assert.ok(small.w > 480 && small.w < 680, `a widget gets a bit under half: ${small.w}`);
    await say(page, 'big');
    const big = await box(page, '#view .stub-widget'), chat = await box(page, '#view .fma-ws-chat');
    assert.ok(big.w > 900 && chat.w >= 340 && chat.w < 460, `a large one gets most of it: ${big.w} beside ${chat.w}`);

    // One chip per thing shown; the open one's × gives the conversation the page back, and its chip opens it again.
    assert.deepEqual(await page.locator('#tabs button').evaluateAll((els) => els.map((el) => [el.innerText.trim(), el.getAttribute('aria-pressed')])), [['To-dos', 'false'], ['Automations', 'true']]);
    await page.locator('#tabs button').nth(1).click(); await settle(page);
    assert.equal(await page.locator('#view .stub-widget').count(), 0);
    shell = await box(page, '#view .fma-compose-shell');
    assert.ok(Math.abs(shell.x + shell.w / 2 - 720) < 4);
    await page.locator('#tabs button').nth(0).click(); await settle(page);
    assert.equal(await page.locator('#view .stub-widget').innerText(), 'small');

    // Conversations slide in from the left; an old one comes back with what it showed.
    await page.evaluate(() => window.surface.toggleConversations()); await settle(page);
    assert.equal((await box(page, '#view .fma-sidebar')).x, 0);
    await page.locator('#view .fma-sidebar [data-nav][data-id="old"]').click(); await settle(page);
    assert.match(await page.locator('#view .fma-msg.assistant').first().innerText(), /Two customers/);
    assert.equal(await page.locator('#tabs button').innerText(), 'Unpaid');
    assert.ok((await box(page, '#view .fma-sidebar')).right <= 1, 'it goes away once one is chosen');

    // A new one starts again in the middle with nothing beside it.
    assert.equal(await page.evaluate(() => window.surface.newConversation()), true); await settle(page);
    assert.ok(await page.locator('.fma-page-hi').isVisible());
    assert.equal(await page.locator('#tabs button').count(), 0);
    // The assistant's buttons elsewhere come here.
    await page.evaluate(() => document.activeElement.blur());
    assert.equal(await page.evaluate(() => PlatformAssistant.dock.focusPage()), true);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.fma), 'input');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a phone the box stays at the bottom and what is shown opens over the conversation', async () => {
  const { browser, page, errors } = await open(390, 780);
  try {
    await settle(page);
    const shell = await box(page, '#view .fma-compose-shell'), starter = await box(page, '#view .fma-page-starters button');
    assert.ok(shell.bottom > 730 && starter.bottom <= shell.y, 'the box at the bottom, the starters over it');
    await say(page, 'small');
    const widget = await box(page, '#view .stub-widget'), chat = await box(page, '#view .fma-ws-chat');
    assert.ok(widget.bottom <= chat.y + 1 && widget.w > 340, 'the widget above the conversation, across the screen');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'nothing sticks out sideways');
    await page.locator('#tabs button').click(); await settle(page);
    assert.ok((await box(page, '#view .fma-ws-chat')).h > 700);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
