// GP-268: on a phone a message composer is simplified. The format bar keeps Bold, Italic and Strikethrough and
// one More menu; the row keeps what the caller leaves there (attach, dictate, record); every other control and
// format is in that menu, labelled. Desktop is unchanged. Italic is drawn, not a font's missing italic glyph.
// Runs the real channels-ui.js in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script src="/libraries/channels-ui/channels-ui.js"></script></head>
  <body style="margin:0;font-family:Arial"><form id="form"><div id="mount"></div><div id="row"></div></form></body></html>`;

async function open(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    let body = '';
    try { body = readFileSync(new URL(`../public${url.pathname}`, import.meta.url), 'utf8'); } catch { return route.fulfill({ status: 404, body: '' }); }
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    const widgets = window.FirstMateChannels.composerWidgets, editor = widgets.createEditor('Write');
    const bar = widgets.formatBar(editor);
    document.getElementById('mount').append(bar, editor);
    const row = document.getElementById('row'), tool = (label) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', label); b.textContent = label[0]; row.append(b); return b; };
    const emoji = tool('Insert emoji'); tool('Attach a file'); tool('Dictate message'); tool('Record an audio note');
    const mention = widgets.mentionButton(editor, document.getElementById('form'), { mount: row });
    emoji.onclick = () => { window.__emoji = (window.__emoji || 0) + 1; };
    window.__more = widgets.simplify(bar, [emoji, mention], editor);
  });
  return { page, errors };
}
const shown = (page, selector) => page.evaluate((selector) => [...document.querySelectorAll(selector)].filter((node) => node.getClientRects().length).map((node) => node.getAttribute('aria-label')), selector);

test('a phone composer keeps B, I, S and More on top and attach, dictate, record below', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser, 433);
    assert.deepEqual(await shown(page, '.fm-ch-formatbar button'), ['Bold', 'Italic', 'Strikethrough', 'More options']);
    assert.deepEqual(await shown(page, '#row > button'), ['Attach a file', 'Dictate message', 'Record an audio note']);
    assert.match(await page.$eval('.fm-ch-formatbar [aria-label=Italic]', (node) => node.innerHTML), /^<svg/);
    await page.click('.fm-ch-formatbar .fm-ch-more-actions');
    const items = await page.$$eval('.fm-ch-more-labelled [role=menuitem]', (nodes) => nodes.map((node) => node.textContent.trim()));
    assert.ok(items[0].endsWith('Insert emoji') && items[1].endsWith('Mention a teammate'), items.join(' | '));
    for (const format of ['Bulleted list', 'Numbered list', 'Link', 'Clear formatting', 'Quote', 'Code block']) assert.ok(items.some((item) => item.endsWith(format)), format);
    assert.ok(!items.some((item) => /Bold|Italic|Strikethrough|Attach a file|Dictate|Record an audio/.test(item)));
    // GP-282: the menu is two columns, as wide as the phone allows, and shows every item without scrolling.
    const box = await page.$eval('.fm-ch-popover', (pop) => {
      const rect = pop.getBoundingClientRect(), lefts = new Set([...pop.querySelectorAll('[role=menuitem]')].map((item) => Math.round(item.getBoundingClientRect().left)));
      const clipped = [...pop.querySelectorAll('[role=menuitem]')].filter((item) => item.scrollWidth > item.clientWidth + 1).length;
      return { left: rect.left, right: rect.right, width: rect.width, columns: lefts.size, scrolls: pop.scrollHeight > pop.clientHeight + 1, clipped };
    });
    assert.equal(box.columns, 2, JSON.stringify(box));
    assert.ok(!box.scrolls && box.left >= 8 && box.right <= 433 - 8 && box.width >= 400, JSON.stringify(box));
    assert.equal(box.clipped, 0, JSON.stringify(box));
    await page.click('.fm-ch-more-labelled [role=menuitem]:first-child');
    assert.equal(await page.evaluate(() => window.__emoji), 1, 'a menu item runs the control it stands for');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a desktop composer is not simplified', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser, 1200);
    assert.equal(await page.evaluate(() => window.__more), null);
    assert.ok((await shown(page, '.fm-ch-formatbar button')).includes('Bulleted list'));
    assert.deepEqual(await shown(page, '#row > button'), ['Insert emoji', 'Attach a file', 'Dictate message', 'Record an audio note', 'Mention a teammate']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
