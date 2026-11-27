// The edit-mode registration contract (public/libraries/edit-mode/registry.js): register, describe, preview, draftFor,
// automatic unregister when an element leaves, the platform-api.js stub handing its early handles over, and frames
// mirroring the top page. The slot library and the flow player run their own editables against this contract.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFixture } from './helpers/edit-mode-fixture.mjs';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const REGISTRY = readFileSync(new URL('../public/libraries/edit-mode/registry.js', import.meta.url), 'utf8');
const PLATFORM_API = readFileSync(new URL('../public/libraries/platform-api/platform-api.js', import.meta.url), 'utf8');
let browser, fixture;
before(async () => { fixture = await startFixture(); browser = await chromium.launch({ executablePath: CHROME, headless: true }); });
after(async () => { await browser?.close(); await fixture?.close(); });

test('register, describe, preview, draftFor and automatic unregister', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><html><head></head><body><div id="slot"><button data-fm-slot-item="a">A</button></div><div id="flow"></div></body></html>');
    await page.addScriptTag({ content: REGISTRY });
    const result = await page.evaluate(async () => {
      const E = window.FirstMateEditables;
      const events = [];
      E.on('*', (detail) => events.push(detail.type));
      const changes = [];
      E.on('change', (detail) => changes.push(detail));
      const previews = [];
      const slot = E.register(document.getElementById('slot'), { kind: 'slot', target: 'slot:test.row', label: ['em_t', 'Test row'], describe: () => ({ kind: 'slot', slot_id: 'test.row', items: [{ id: 'a' }] }), preview: (draft) => previews.push(draft) });
      E.register(document.getElementById('flow'), { kind: 'flow', target: 'flow:f1', label: ['em_f', 'Flow'], describe: () => ({ kind: 'flow', flow_id: 'f1' }), preview: () => {} });
      const marks = [document.getElementById('slot').getAttribute('data-fm-editable'), document.getElementById('flow').getAttribute('data-fm-editable'), document.getElementById('flow').hasAttribute('data-fm-flow-surface')];
      const throws = [];
      for (const bad of [[null, {}], [document.body, { kind: 'menu', target: 'slot:x' }], [document.body, { kind: 'slot', target: 'javascript:x()', describe() {}, preview() {} }], [document.body, { kind: 'slot', target: 'slot:x' }]]) {
        try { E.register(...bad); throws.push(false); } catch (_) { throws.push(true); }
      }
      const listed = E.list().map((entry) => [entry.kind, entry.target, entry.def.describe().kind]);
      const offDraft = E.draftFor('slot:test.row');
      E._setState({ active: true, drafts: new Map([['slot:test.row', { changes: { a: { label: 'Aa' } } }]]) });
      const onDraft = E.draftFor('slot:test.row');
      E._setState({ previewing: true });
      const previewing = E.previewing;
      slot.changed();
      E._setState({ active: false });
      const afterOff = [E.active, E.previewing, E.draftFor('slot:test.row')];
      document.getElementById('flow').remove();
      E.register(document.body.appendChild(document.createElement('div')), { kind: 'slot', target: 'slot:test.other', label: ['x', 'X'], describe: () => ({}), preview: () => {} });
      const afterRemove = E.list().map((entry) => entry.target);
      slot.unregister();
      return { marks, throws, listed, offDraft, onDraft, previewing, afterOff, afterRemove, left: E.list().map((entry) => entry.target), slotMark: document.getElementById('slot').hasAttribute('data-fm-editable'), events, changes: changes.map((c) => [c.active, c.previewing, c.targets]) };
    });
    assert.deepEqual(result.marks, ['slot:test.row', 'flow:f1', true], 'DOM marks set by register');
    assert.deepEqual(result.throws, [true, true, true, true], 'bad registrations are refused');
    assert.deepEqual(result.listed, [['slot', 'slot:test.row', 'slot'], ['flow', 'flow:f1', 'flow']]);
    assert.equal(result.offDraft, null, 'no draft while edit mode is off');
    assert.deepEqual(result.onDraft, { changes: { a: { label: 'Aa' } } });
    assert.equal(result.previewing, true);
    assert.deepEqual(result.afterOff, [false, false, null], 'switching off drops drafts and preview');
    assert.deepEqual(result.afterRemove, ['slot:test.row', 'slot:test.other'], 'an element that left the page is unregistered');
    assert.deepEqual(result.left, ['slot:test.other']);
    assert.equal(result.slotMark, false);
    assert.deepEqual(result.changes, [[true, false, ['slot:test.row']], [true, true, []], [false, false, []]]);
    assert.ok(result.events.includes('changed') && result.events.includes('unregistered'));
  } finally { await page.close(); }
});

test('the platform-api stub keeps early handles; frames mirror the top page; Ctrl+Shift+E asks the server first', async () => {
  const page = await browser.newPage();
  try {
    // platform-api.js defines the stub and loads the registry; an editable registered before it loads is adopted.
    await page.route('**/libraries/edit-mode/registry.js*', (route) => route.fulfill({ contentType: 'text/javascript', body: REGISTRY }));
    await page.goto(`${fixture.url}/frame.html`);
    const adopted = await page.evaluate(async (source) => {
      delete window.FirstMateEditables;
      document.querySelectorAll('script[src*="registry.js"]').forEach((s) => s.remove());
      const div = document.body.appendChild(document.createElement('div'));
      (0, eval)(source);
      const stubbed = !window.FirstMateEditables.version;
      const early = window.FirstMateEditables.register(div, { kind: 'slot', target: 'slot:early.row', label: ['e', 'Early'], describe: () => ({}), preview: () => {} });
      for (let i = 0; i < 50 && !window.FirstMateEditables.version; i++) await new Promise((r) => setTimeout(r, 20));
      const listed = window.FirstMateEditables.list().map((entry) => entry.target);
      early.unregister();
      return { stubbed, real: !!window.FirstMateEditables.version, listed, after: window.FirstMateEditables.list().map((entry) => entry.target) };
    }, PLATFORM_API);
    assert.equal(adopted.stubbed, true);
    assert.equal(adopted.real, true);
    assert.ok(adopted.listed.includes('slot:early.row'), 'the early registration is adopted');
    assert.ok(!adopted.after.includes('slot:early.row'), 'and its handle now drives the real registry');

    // Frames: the top page's editor pushes state into each frame's registry.
    await page.goto(`${fixture.url}/fixture.html`);
    await page.waitForFunction(() => window.__ready);
    const frame = page.frame({ url: /frame\.html/ });
    await frame.waitForFunction(() => window.__ready);
    assert.equal(await frame.evaluate(() => window.FirstMateEditables.active), false);
    await page.keyboard.press('Control+Shift+E');
    await page.waitForFunction(() => window.FirstMateEditables.active);
    await frame.waitForFunction(() => window.FirstMateEditables.active);
    assert.ok(fixture.state.requests.includes('GET /v1/edit-mode/organizations/org_test/access'), 'the server is asked before the editor loads');
    await page.evaluate(() => window.FirstMateEditables.exit());
    await frame.waitForFunction(() => !window.FirstMateEditables.active);
  } finally { await page.close(); }
});
