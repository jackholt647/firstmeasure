// GP-344: files dragged from the desktop onto any assistant conversation, or pasted into its message, are attached like
// the + menu's (chips until sent), with a drop highlight, and the browser never opens the dropped file itself. Runs the
// real library in Chromium with an embedded surface.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LIBRARY = readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}#host{display:flex;width:900px;height:700px}</style><script>window.Portal = {};</script>
<script src="/platform-assistant.js"></script></head><body><div id="host"></div></body></html>`;

async function withAssistant(run){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill(new URL(route.request().url()).pathname === '/' ? { contentType: 'text/html', body: PAGE } : { contentType: 'text/javascript', body: LIBRARY }));
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { window.__surface = window.PlatformAssistant.mountSurface(document.getElementById('host'), {}); });
    page.on('dialog', (dialog) => dialog.dismiss());
    await run(page);
  } finally { await browser.close(); }
}

// Fires a desktop file drag (enter, over, drop) on an element; returns the highlight during it and what the drop did.
const drag = (page, selector, files, { drop = true } = {}) => page.evaluate(({ selector, files, drop }) => {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(new File([file.body || 'x'], file.name, { type: file.type || '' }));
  const target = document.querySelector(selector), composer = document.querySelector('.fma-composer');
  const fire = (type) => { const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }); target.dispatchEvent(event); return event; };
  fire('dragenter'); const over = fire('dragover');
  const during = composer.dataset.dropping;
  const end = drop ? fire('drop') : fire('dragleave');
  return { during, overPrevented: over.defaultPrevented, endPrevented: end.defaultPrevented, after: composer.dataset.dropping };
}, { selector, files, drop });
const chips = (page) => page.evaluate(() => [...document.querySelectorAll('.fma-attachment span')].map((span) => span.textContent));

test('a file dropped on the message box or the conversation is attached, highlighted while over it', async () => {
  await withAssistant(async (page) => {
    let result = await drag(page, 'textarea[data-fma=input]', [{ name: 'proposal.pdf', type: 'application/pdf' }]);
    assert.equal(result.during, 'true', 'the composer is highlighted while a file is over it');
    assert.ok(result.overPrevented && result.endPrevented, 'the browser does not open the dropped file');
    assert.equal(result.after, 'false', 'the highlight goes when the file is dropped');
    result = await drag(page, '.fma-msgs', [{ name: 'roof.png', type: 'image/png' }]);
    assert.ok(result.endPrevented);
    assert.deepEqual(await chips(page), ['proposal.pdf', 'roof.png']);
    assert.equal(await page.evaluate(() => document.querySelector('.fma-composer').dataset.canSend), 'true', 'attached files can be sent');
    const shell = await page.evaluate(() => { document.querySelector('.fma-composer').dataset.dropping = 'true'; return getComputedStyle(document.querySelector('.fma-compose-shell')).borderTopStyle; });
    assert.equal(shell, 'dashed', 'the drop state is drawn');
  });
});

test('dragging away clears the highlight and attaches nothing; drags without files are left alone', async () => {
  await withAssistant(async (page) => {
    const left = await drag(page, 'textarea[data-fma=input]', [{ name: 'a.pdf', type: 'application/pdf' }], { drop: false });
    assert.equal(left.during, 'true');
    assert.equal(left.after, 'false');
    const text = await drag(page, 'textarea[data-fma=input]', []);
    assert.equal(text.overPrevented, false, 'a text drag keeps the browser default (dropping text into the box)');
    assert.notEqual(text.during, 'true');
    assert.deepEqual(await chips(page), []);
  });
});

test('the five-file limit still applies to drops', async () => {
  await withAssistant(async (page) => {
    await drag(page, 'textarea[data-fma=input]', [1, 2, 3, 4, 5, 6].map((n) => ({ name: `f${n}.pdf`, type: 'application/pdf' })));
    assert.deepEqual(await chips(page), []);
  });
});

test('a pasted file is attached; pasted rich text stays text', async () => {
  await withAssistant(async (page) => {
    const paste = (withHtml) => page.evaluate((withHtml) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['x'], 'screenshot.png', { type: 'image/png' }));
      if (withHtml) transfer.setData('text/html', '<p>Copied text</p>');
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer });
      document.querySelector('textarea[data-fma=input]').dispatchEvent(event);
      return event.defaultPrevented;
    }, withHtml);
    assert.equal(await paste(false), true);
    assert.deepEqual(await chips(page), ['screenshot.png']);
    assert.equal(await paste(true), false, 'rich text from Word or a web page pastes as text');
    assert.deepEqual(await chips(page), ['screenshot.png']);
  });
});
