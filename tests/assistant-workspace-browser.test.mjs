// GP-311: the assistant's standard workspace (PlatformAssistant.workspace): the conversation on one side with its
// composer under it, the content on the other, told apart by room; a divider that shows only on hover and drags; one
// side at a time on a phone. Ops configuration, Operations settings and the flow script editor draw it. Runs the real
// library in Chromium; the assistant itself is not mounted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LIBRARY = readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><style>body{margin:0}#host{display:flex;width:1200px;height:700px}</style><script>window.Portal = {};</script>
<script src="/platform-assistant.js"></script></head><body><div id="host"></div></body></html>`;

async function withPage(viewport, run){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill(new URL(route.request().url()).pathname === '/' ? { contentType: 'text/html', body: PAGE } : { contentType: 'text/javascript', body: LIBRARY }));
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await run(page);
  } finally { await browser.close(); }
}

const boxes = (page) => page.evaluate(() => {
  const ws = document.querySelector('.fma-ws'), box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), width: Math.round(r.width) }; };
  return { chat: box(ws.querySelector(':scope>.fma-ws-chat')), split: box(ws.querySelector(':scope>.fma-split')), content: box(ws.querySelector(':scope>.fma-ws-content')) };
});

test('the conversation goes on the side asked for, with the content beside it and no line between', async () => {
  await withPage({ width: 1300, height: 800 }, async (page) => {
    await page.evaluate(() => { const content = document.createElement('main'); content.id = 'content'; window.__ws = window.PlatformAssistant.workspace(document.getElementById('host'), { content, chatWidth: 30 }); });
    let b = await boxes(page);
    assert.ok(b.chat.x < b.split.x && b.split.x < b.content.x, 'left: conversation, divider, content');
    assert.ok(Math.abs(b.chat.width - 360) <= 2, `the conversation takes 30 % (${b.chat.width})`);
    assert.equal(await page.evaluate(() => document.querySelector('#content').parentElement.classList.contains('fma-ws-content')), true);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fma-ws>.fma-split'), '::before').backgroundColor), 'rgba(0, 0, 0, 0)', 'the divider is invisible until hovered');
    await page.evaluate(() => window.__ws.setSide('right'));
    b = await boxes(page);
    assert.ok(b.content.x < b.split.x && b.split.x < b.chat.x, 'right: content, divider, conversation');
    await page.evaluate(() => window.__ws.setChatHidden(true));
    await page.waitForTimeout(400);
    b = await boxes(page);
    assert.ok(b.content.width >= 1198, `with no conversation the content takes the whole width (${b.content.width})`);
  });
});

test('dragging the divider resizes the conversation from its own side and is remembered', async () => {
  await withPage({ width: 1300, height: 800 }, async (page) => {
    await page.evaluate(() => { localStorage.clear(); window.__ws = window.PlatformAssistant.workspace(document.getElementById('host'), { side: 'right', chatWidth: 30, widthKey: 'test' }); });
    const before = (await boxes(page)).chat.width;
    const split = await page.locator('.fma-ws>.fma-split').boundingBox();
    await page.mouse.move(split.x + split.width / 2, 300);
    await page.mouse.down();
    await page.mouse.move(split.x + split.width / 2 - 120, 300, { steps: 6 });
    await page.mouse.up();
    const after = (await boxes(page)).chat.width;
    assert.ok(after > before + 80, `dragging toward the content widens a conversation on the right (${before} -> ${after})`);
    assert.ok(Number(await page.evaluate(() => localStorage.getItem('fma:ws:test'))) > 30, 'the width is remembered');
  });
});

test('on a phone one side shows at a time', async () => {
  await withPage({ width: 420, height: 800 }, async (page) => {
    await page.evaluate(() => { document.getElementById('host').style.width = '420px'; window.__ws = window.PlatformAssistant.workspace(document.getElementById('host'), {}); });
    const shown = () => page.evaluate(() => ['.fma-ws-chat', '.fma-ws-content', '.fma-split'].map((s) => getComputedStyle(document.querySelector(`.fma-ws>${s}`)).display));
    assert.deepEqual(await shown(), ['none', 'block', 'none']);
    await page.evaluate(() => window.__ws.showChat(true));
    assert.deepEqual(await shown(), ['flex', 'none', 'none']);
  });
});

test('the conversation scrollbar sits on the agent\'s side, and the bubbles stay where they were (GP-345)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill(new URL(route.request().url()).pathname === '/' ? { contentType: 'text/html', body: PAGE } : new URL(route.request().url()).pathname === '/platform-assistant.js' ? { contentType: 'text/javascript', body: LIBRARY } : { contentType: 'application/json', body: '{}' }));
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    const measure = (side) => page.evaluate(async (side) => {
      const host = document.getElementById('host'); host.innerHTML = '';
      const ws = window.PlatformAssistant.workspace(host, { side });
      ws.mount({});
      const msgs = ws.element.querySelector('.fma-msgs');
      for (let i = 0; i < 20; i++) for (const role of ['assistant', 'user']) msgs.append(Object.assign(document.createElement('div'), { className: `fma-msg ${role}`, textContent: `${role} ${i}` }));
      const box = msgs.getBoundingClientRect(), a = msgs.querySelector('.assistant').getBoundingClientRect(), u = msgs.querySelector('.user').getBoundingClientRect();
      return { gutter: msgs.offsetWidth - msgs.clientWidth, scrollbarLeft: msgs.clientLeft > 0, assistant: Math.round(a.left - box.left), user: Math.round(box.right - u.right), text: getComputedStyle(msgs.querySelector('.assistant')).direction };
    }, side);
    const left = await measure('left'), right = await measure('right');
    assert.ok(left.gutter > 0 && right.gutter > 0, 'the conversation scrolls with a visible scrollbar');
    assert.equal(left.scrollbarLeft, true, 'agent on the left: scrollbar on the left');
    assert.equal(right.scrollbarLeft, false, 'agent on the right: scrollbar on the right');
    assert.equal(left.text, 'ltr', 'messages still read left to right');
    assert.ok(left.assistant - left.gutter < 30 && right.assistant < 30, `assistant bubbles stay on the left (${left.assistant}, ${right.assistant})`);
    assert.ok(left.user < 30 && right.user - right.gutter < 30, `the person's bubbles stay on the right (${left.user}, ${right.user})`);
  } finally { await browser.close(); }
});

test('with nothing on the content side the conversation sits centred, a little wider, and slides to its side when content comes (GP-349)', async () => {
  await withPage({ width: 1300, height: 800 }, async (page) => {
    await page.evaluate(() => { window.__ws = window.PlatformAssistant.workspace(document.getElementById('host'), { chatWidth: 30 }); window.__ws.chat.innerHTML = '<div id="msg" style="height:80px"></div>'; window.__ws.setContentEmpty(true); });
    const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
    const message = () => page.evaluate(() => { const r = document.getElementById('msg').getBoundingClientRect(); return { x: Math.round(r.x), width: Math.round(r.width) }; });
    await settle();
    let m = await message();
    assert.ok(Math.abs(m.width - 760) <= 2 && Math.abs(m.x - 220) <= 2, `centred and wider than the 360px column (${JSON.stringify(m)})`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fma-ws-content')).visibility), 'hidden');
    await page.evaluate(() => window.__ws.setContentEmpty(false));
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 90)));
    const moving = await message();
    assert.ok(moving.width < 760 && moving.width > 360, `it slides, not jumps (${moving.width})`);
    await settle();
    m = await message();
    assert.ok(m.x === 0 && Math.abs(m.width - 360) <= 2, `back on its side (${JSON.stringify(m)})`);
    await page.evaluate(() => { window.__ws.setChatHidden(true); window.__ws.setContentEmpty(true); });
    await settle();
    assert.equal((await boxes(page)).content.width, 1200, 'the conversation closed: the content keeps the whole width');
  });
  await withPage({ width: 800, height: 800 }, async (page) => {
    await page.evaluate(() => { document.getElementById('host').style.width = '800px'; window.__ws = window.PlatformAssistant.workspace(document.getElementById('host'), {}); window.__ws.chat.innerHTML = '<div id="msg" style="height:80px"></div>'; window.__ws.showChat(true); window.__ws.setContentEmpty(true); });
    assert.equal(await page.evaluate(() => Math.round(document.getElementById('msg').getBoundingClientRect().width)), 800, 'a phone is unchanged');
  });
});
