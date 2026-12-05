// GP-554: in the assistant's conversation a table in a reply fits its bubble (starts with the text, keeps whole words,
// scrolls inside its own frame), a chart card's close button sits inside the chat, and a tap on a table opens it large
// in one modal on the portal's stack that Escape closes without closing the conversation. Runs the real library in
// Chromium with a minimal modal stack; the assistant talks to no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILES = {
  '/platform-assistant.js': readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8'),
  '/firstmate-markdown.js': readFileSync(new URL('../public/libraries/doc-markdown/firstmate-markdown.js', import.meta.url), 'utf8'),
};
const ORIGIN = 'http://fm.test';
// The portal's modal stack, reduced to what the assistant uses: register, close, top, and Escape in document capture.
const MODALS = `window.Portal = { modals: (() => { const stack = []; const close = (entry) => { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); entry.options.onClose?.('escape'); return true; };
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && stack.length) { close(stack[stack.length - 1]); event.stopImmediatePropagation(); } }, true);
  return { register(el, options) { const entry = { el, options }; stack.push(entry); return { close: () => close(entry), isTop: () => stack[stack.length - 1] === entry }; }, snapshot: () => stack.map((entry) => entry.options.id) }; })() };`;
const PAGE = `<!doctype html><html><head><style>body{margin:0}#host{display:flex;width:1200px;height:700px}</style><script>${MODALS}</script>
<script src="/firstmate-markdown.js"></script><script src="/platform-assistant.js"></script></head><body><div id="host"></div></body></html>`;
const REPLY = `Here is contract value sold per lead issued for the rolling 30 days, by salesperson.

| Salesperson | Contract value sold | Leads issued | Sold value per lead |
|---|---:|---:|---:|
| Derek Lawson | $65,174.99 | 9 | **$7,241.67** |
| Jasmine Ortiz | $56,171.19 | 12 | **$4,680.93** |`;

async function withConversation(width, run){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      route.fulfill(path === '/' ? { contentType: 'text/html', body: PAGE } : FILES[path] ? { contentType: 'text/javascript', body: FILES[path] } : { contentType: 'application/json', body: '{}' });
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ reply, width }) => {
      document.getElementById('host').style.width = `${width}px`;
      const ws = window.PlatformAssistant.workspace(document.getElementById('host'), { chatWidth: 30 });
      ws.mount({});
      ws.showChat(true);
      const msgs = ws.element.querySelector('.fma-msgs');
      msgs.insertAdjacentHTML('beforeend', `<div class="fma-msg assistant" id="reply">${window.FMMarkdown.render(reply)}</div>
        <article class="fma-panel inline" id="panel"><button type="button" class="fma-icon-btn fma-floating-close">x</button><div class="fma-panel-body"><section class="fma-visualization"><h4>Chart</h4><div style="height:120px"></div></section></div></article>`);
    }, { reply: REPLY, width });
    await run(page);
  } finally { await browser.close(); }
}

const layout = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; };
  const reply = document.getElementById('reply'), wrap = reply.querySelector('.fm-markdown-table');
  return {
    bubble: box(reply), text: box(reply.querySelector('p')), wrap: box(wrap),
    // A cell whose text is wider than the cell has been cut or broken inside a word.
    brokenWords: [...wrap.querySelectorAll('th,td')].filter((cell) => [...cell.textContent.split(/\s+/)].some((word) => {
      const probe = document.createElement('span'); probe.textContent = word; probe.style.whiteSpace = 'nowrap'; cell.append(probe);
      const wide = probe.getBoundingClientRect().width > cell.clientWidth; probe.remove(); return wide && getComputedStyle(cell).whiteSpace !== 'nowrap';
    })).map((cell) => cell.textContent),
    msgs: box(document.querySelector('.fma-msgs')), close: box(document.querySelector('#panel>.fma-floating-close')),
  };
});

for (const [name, width] of [['desktop', 1200], ['phone', 380]]) {
  test(`a table in a reply fits its bubble and the card's close button is inside the chat (${name})`, async () => {
    await withConversation(width, async (page) => {
      const l = await layout(page);
      assert.equal(l.wrap.left, l.text.left, `the table starts where the text starts (${JSON.stringify(l)})`);
      assert.ok(l.wrap.right <= l.bubble.right, `the table and its lines stay inside the bubble (${JSON.stringify(l)})`);
      assert.deepEqual(l.brokenWords, [], 'no word is broken or cut');
      assert.ok(l.close.right <= l.msgs.right && l.close.left >= l.msgs.left, `the close button is inside the chat (${JSON.stringify(l)})`);
    });
  });
}

test('a tap on a table opens it large on the modal stack; Escape closes only that', async () => {
  await withConversation(1200, async (page) => {
    await page.click('#reply .fm-markdown-table td');
    assert.equal(await page.locator('.fma-zoom').count(), 1, 'the enlarged view is open');
    assert.deepEqual(await page.evaluate(() => window.Portal.modals.snapshot()), ['assistant-zoom']);
    assert.equal(await page.locator('.fma-zoom table tbody tr').count(), 2, 'it shows the same table');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.fma-zoom').count(), 0, 'Escape closes it');
    assert.equal(await page.locator('#reply').count(), 1, 'the conversation is still there');
    await page.click('#reply .fm-markdown-table td');
    await page.click('.fma-zoom [data-zoom-close]');
    assert.equal(await page.locator('.fma-zoom').count(), 0, 'the close button closes it');
    assert.deepEqual(await page.evaluate(() => window.Portal.modals.snapshot()), [], 'and takes it off the stack');
  });
});
