// GP-373: the assistant's changes to a document, live in its preview (public/libraries/doc-agent-live). A
// `documents.agent.changed` platform event for the open document draws it again and points out what changed: a new
// block reveals and glows, a changed one glows, an untouched one stays still; `working` shows the pill until `done`.
// Under prefers-reduced-motion there is an outline only. Another document's events are ignored. Run with CHROME_PATH set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(new URL('../public/libraries/doc-agent-live/doc-agent-live.js', import.meta.url), 'utf8');

// A stand-in for the renderer's output: pages of nodes with data-node-id, drawn from a list of [id, type, text].
const PAGE = `<div id="host" style="width:600px;height:500px"><div data-viewer-scroll style="height:500px;overflow:auto"><div data-viewer-stage></div></div></div>
<script>
  window.drawDoc = (nodes) => {
    const stage = document.querySelector('[data-viewer-stage]');
    stage.innerHTML = '<div class="fmdoc-page" style="position:relative;width:560px;min-height:700px">' + nodes.map(([id, type, text]) =>
      '<div data-node-id="' + id + '" data-node-type="' + type + '" style="padding:8px">' + text + '</div>').join('') + '</div>';
    stage.dispatchEvent(new CustomEvent('fmdoc:ready'));
  };
  const subscribers = [];
  window.PlatformRealtime = { subscribe(org, prefix, handler) { subscribers.push({ org, prefix, handler }); return () => {}; } };
  window.emit = (topic, payload) => subscribers.forEach((entry) => topic.startsWith(entry.prefix) && entry.handler({ topic, payload }));
</script>`;

async function mounted(browser, { reducedMotion = 'no-preference' } = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 }, reducedMotion });
  await page.route('https://live.test/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/doc-agent-live.js')) return route.fulfill({ contentType: 'text/javascript', body: SOURCE });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await page.goto('https://live.test/');
  await page.addScriptTag({ url: '/libraries/doc-agent-live/doc-agent-live.js' });
  await page.evaluate(() => {
    window.next = [['nd_title', 'text', 'Proposal'], ['nd_body', 'text', 'Old words'], ['nd_total', 'text', '$10,000']];
    window.drawDoc(window.next);
    window.live = window.FMDocAgentLive.attach(document.getElementById('host'), { orgId: 'org_1', documentId: 'doc_1', reload: async () => { window.drawDoc(window.next); return true; } });
  });
  return page;
}

const classesOf = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-node-id]')].map((el) => [el.getAttribute('data-node-id'), el.className])));

test('a change the assistant saves is drawn and pointed out; working shows until done', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await mounted(browser);
    await page.evaluate(() => window.emit('documents.agent.working', { document_id: 'doc_1' }));
    assert.equal(await page.evaluate(() => document.getElementById('host').classList.contains('fm-dal-working')), true);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fm-dal-pill')).display !== 'none' && !!document.querySelector('.fm-dal-pill').textContent.trim()), true);

    // Another document's change does nothing.
    await page.evaluate(() => { window.next = [['nd_title', 'text', 'Other'], ['nd_body', 'text', 'Other'], ['nd_total', 'text', '$1']]; window.emit('documents.agent.changed', { document_id: 'doc_2' }); });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.querySelector('[data-node-id="nd_title"]').textContent), 'Proposal');

    await page.evaluate(() => {
      window.next = [['nd_title', 'text', 'Proposal'], ['nd_photos', 'frame', '<div data-node-id="nd_photo" data-node-type="image">photo</div>'], ['nd_body', 'text', 'What we will do'], ['nd_total', 'text', '$10,000']];
      window.emit('documents.agent.changed', { document_id: 'doc_1', revision: 8, nodes: ['nd_body'] });
    });
    await page.waitForFunction(() => document.querySelector('[data-node-id="nd_body"]').textContent === 'What we will do');
    await page.waitForFunction(() => document.querySelector('[data-node-id="nd_photos"]')?.classList.contains('fm-dal-new'));
    const marked = await classesOf(page);
    assert.match(marked.nd_body, /fm-dal-glow/, 'the changed text glows');
    assert.match(marked.nd_photos, /fm-dal-new/, 'the new block reveals');
    assert.doesNotMatch(marked.nd_photo, /fm-dal/, 'inside a new block only the block is pointed out');
    assert.doesNotMatch(marked.nd_title, /fm-dal/, 'what did not change stays still');
    assert.doesNotMatch(marked.nd_total, /fm-dal/);

    await page.evaluate(() => window.emit('documents.agent.done', { document_id: 'doc_1' }));
    await page.waitForFunction(() => !document.getElementById('host').classList.contains('fm-dal-working'));

    // refresh() (the reply is in) draws again; with nothing new nothing is pointed out.
    await page.waitForTimeout(3100);
    assert.equal(await page.evaluate(() => window.live.refresh()), true);
    assert.equal(Object.values(await classesOf(page)).some((name) => /fm-dal/.test(name)), false);
  } finally {
    await browser.close();
  }
});

test('under prefers-reduced-motion a change gets an outline, with no animation', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await mounted(browser, { reducedMotion: 'reduce' });
    await page.evaluate(() => { window.next = [['nd_title', 'text', 'Proposal'], ['nd_body', 'text', 'New words'], ['nd_total', 'text', '$10,000']]; window.emit('documents.agent.changed', { document_id: 'doc_1' }); });
    await page.waitForFunction(() => document.querySelector('[data-node-id="nd_body"]').classList.contains('fm-dal-still'));
    assert.equal(await page.evaluate(() => document.querySelector('[data-node-id="nd_body"]').getAnimations().length), 0);
  } finally {
    await browser.close();
  }
});
