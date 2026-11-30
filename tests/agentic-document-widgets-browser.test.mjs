// GP-395 (docs/architecture/flows.md, "Generate Change Order and Generate Completion Certificate"): the widget source
// `document` (public/libraries/flows/agentic-document-widgets.js) draws one step of a draft's own workflow in the
// conversation with the real document workflow runtime, saves each change on the draft, says "These look right" when
// the step is done, and takes the agent's changes. The documents API and the player are stubs. SHOTS=<dir> saves a screenshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const file = (path) => readFile(new URL(`../public/${path}`, import.meta.url), 'utf8');
const WORKFLOW = {
  schema_version: 1, name: 'Change order',
  contract: { params: { reason: { type: 'text', label: 'What is changing and why', required: true }, change_date: { type: 'date', label: 'Date' } } },
  steps: [
    { id: 'change', title: 'What is changing', audience: ['internal'], items: [{ kind: 'text', writes: 'params.reason', label: 'What is changing and why', required: true, presentation: { multiline: true } }] },
    { id: 'payment', title: 'Payment', audience: ['internal'], items: [{ kind: 'date', writes: 'params.change_date', label: 'Date' }] }
  ]
};
const PAGE = `<!doctype html><html><head><style>body{margin:0;font:14px Arial;--primary:#1570ef}#chat{width:620px}</style></head><body><div id="chat"></div></body></html>`;

test('a document step in the conversation: the draft\'s own step, saved as typed, These look right, the agent\'s change', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: await file(path.slice(1)) });
      return route.fulfill({ contentType: 'text/html', body: PAGE });
    });
    await page.goto(`${ORIGIN}/portal/`);
    await page.evaluate((WORKFLOW) => {
      window.calls = []; window.said = []; window.saved = [];
      window.doc = { id: 'doc_co', document_type: 'change_order', status: 'draft', workflow_ref: { workflow_id: 'wfl_change_order' }, params: { reason: '', change_date: '2026-11-30' } };
      window.DocumentsAPI = {
        documents: {
          get: async (org, id) => { window.calls.push(['get', org, id]); return { document: structuredClone(window.doc) }; },
          patch: async (org, id, patch) => { window.calls.push(['patch', org, id, structuredClone(patch)]); Object.assign(window.doc.params, patch.params); return { document: structuredClone(window.doc) }; }
        },
        workflows: { get: async (org, id) => { window.calls.push(['workflow', org, id]); return { workflow: { id, definition: WORKFLOW } }; } }
      };
      window.addEventListener('fm:agentic-document:saved', (event) => window.saved.push(event.detail.documentId));
      window.registered = {};
      window.FirstMateAgenticFlow = { version: 'stub', registerSource: (name, definition) => { window.registered[name] = definition; } };
    }, WORKFLOW);
    await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/agentic-document-widgets.js?v=test` });
    assert.deepEqual(await page.evaluate(() => Object.keys(window.registered)), ['document']);
    assert.equal(await page.evaluate(() => window.registered.document.inline({ config: { step: 'change' } })), true, 'it lives in the conversation');

    // The assistant draws the card in a message; the newest card holds the live form.
    const draw = (step, label) => page.evaluate(({ step, label }) => {
      const chat = document.getElementById('chat');
      const ctx = { orgId: 'o', subject: { document_id: 'doc_co' }, widget: { id: step, label, source: 'document', config: { step } }, element: chat, say: (text) => window.said.push(text) };
      const message = document.createElement('div');
      message.className = 'fma-wcard';
      message.innerHTML = window.registered.document.card({ widget: step }, ctx);
      chat.appendChild(message);
      window.ctx = ctx;
    }, { step, label });
    await draw('change', 'What is changing');
    await page.waitForSelector('#chat [data-fmad-step="change"] textarea');
    assert.equal(await page.locator('#chat .fmdw-foot:visible, #chat .fmdw-rail:visible').count(), 0, 'one step: no step list or Previous / Next');
    assert.equal(await page.locator('#chat [data-fmad-step="change"] [data-fmad-form]').count(), 1);
    await page.fill('#chat [data-fmad-step="change"] textarea', 'Rotted decking along the back eave.');
    await page.click('#chat [data-fmad-done]');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.said), ['These look right']);
    assert.deepEqual(await page.evaluate(() => window.calls.filter((call) => call[0] === 'patch').at(-1)), ['patch', 'o', 'doc_co', { params: { reason: 'Rotted decking along the back eave.' } }], 'saved before it is said, only the params it touched');
    assert.deepEqual(await page.evaluate(() => window.saved), ['doc_co'], 'the page hears the draft changed');
    await page.screenshot(process.env.SHOTS ? { path: `${process.env.SHOTS}/gp395-document-step.png` } : {});

    // The next question: the earlier card folds to a line, the newest is live.
    await draw('payment', 'Payment');
    await page.waitForSelector('#chat [data-fmad-step="payment"] input');
    assert.equal(await page.locator('#chat [data-fmad-step="change"] .fmad-folded').innerText(), 'What is changing');

    // The agent changed the draft: the form reads it again.
    await page.evaluate(() => { window.doc.params.change_date = '2026-12-04'; window.registered.document.apply({ widget: 'payment', set: { changed: true } }, window.ctx); });
    await page.waitForFunction(() => document.querySelector('#chat [data-fmad-step="payment"] input')?.value === '2026-12-04');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
