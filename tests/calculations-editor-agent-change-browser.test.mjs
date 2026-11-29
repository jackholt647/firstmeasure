// GP-306: when the agent changes a line of the Ops configuration editor, the line is scrolled into view first, then
// marked, then what it said is erased and the new text typed, and the assistant's reply waits for all of that
// (mountSurface holdReply). Before, a redraw showed the new text before the scroll and the reply came at once. Runs the
// real editor in Chromium with a stub API and a stub assistant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EDITOR = readFileSync(new URL('../public/libraries/apps/materials/calculations-editor.js', import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><script>
  const groups = ['Shingles', 'Dry-in', 'Ventilation', 'Flashing', 'Fasteners', 'Accessories'], rules = [], described = [];
  groups.forEach((group, g) => { for (let i = 0; i < 6; i++) { const key = group + '-' + i; rules.push({ key, label: group + ' item ' + i, group, enabled: true });
    described.push({ key, product: g === 0 && i === 0 ? 'Owens Corning Duration' : 'Product ' + i, summary: 'Roof squares plus waste.', formula: [] }); } });
  window.__data = { revision: 1, settings: { materials: { enabled: true, rules }, labor: { enabled: true, items: [] }, equipment: { enabled: true } }, described, described_work: { labor: { enabled: true, items: [] }, equipment: null } };
  window.Portal = { appFlags: { current: () => ({}), has: () => true } };
  window.MaterialsAPI = { request: async () => JSON.parse(JSON.stringify(window.__data)) };
  // The editor draws the assistant's standard workspace (GP-311): a stub with the conversation side and the content side.
  window.PlatformAssistant = { mountSurface: () => ({ ready: Promise.resolve() }), workspace: (container, layout) => {
    const chat = document.createElement('div'); container.append(chat, layout.content);
    return { chat, content: layout.content, showChat() {}, isChatShown: () => false, mount: (options) => { window.__assistant = options; chat.textContent = 'assistant'; return { ready: Promise.resolve() }; } };
  } };
</script><script src="/calculations-editor.js"></script></head><body></body></html>`;

test('an agent change scrolls, then types, and the reply waits for it', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill(new URL(route.request().url()).pathname === '/' ? { contentType: 'text/html', body: PAGE } : { contentType: 'text/javascript', body: EDITOR }));
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => window.FirstMateCalculationsEditor.open({ orgId: 'org_1', lists: ['materials'] }));
    await page.waitForSelector('[data-mce-line="m:Shingles-0"]');
    await page.waitForFunction(() => window.__assistant);
    assert.equal(await page.evaluate(() => typeof window.__assistant.holdReply), 'function');
    // The changed line is off screen; the agent saves it during its turn, and its turn ends a moment later.
    await page.evaluate(() => { const artifact = document.querySelector('[data-mce-artifact]'); artifact.scrollTop = artifact.scrollHeight; });
    const result = await page.evaluate(() => new Promise((resolve) => {
      const artifact = document.querySelector('[data-mce-artifact]'), log = [];
      const sample = () => {
        const line = document.querySelector('[data-mce-line="m:Shingles-0"]');
        log.push({ t: performance.now(), top: artifact.scrollTop, product: line?.querySelector('[data-mce-part="product"]').textContent, changing: !!line?.classList.contains('is-changing') });
        if (!window.__done) requestAnimationFrame(sample);
      };
      sample();
      window.__assistant.onTurn('sent');
      setTimeout(() => { window.__data.revision = 2; window.__data.described[0].product = 'GAF Timberline HDZ'; }, 200);
      setTimeout(async () => { await window.__assistant.holdReply({}); const reply = performance.now(); window.__done = true; window.__assistant.onTurn('done'); resolve({ log, reply }); }, 1200);
    }));
    const { log, reply } = result;
    const firstNew = log.find((row) => row.product !== 'Owens Corning Duration');
    const settled = log.find((row) => row.top === 0);
    assert.ok(firstNew && settled, 'the line was scrolled to and changed');
    assert.ok(firstNew.t >= settled.t, 'the text changes only once the scroll has come to rest');
    assert.ok(log.some((row) => row.changing && row.product === 'Owens Corning Duration'), 'the line is marked before its text changes');
    const typed = new Set(log.map((row) => row.product));
    assert.ok([...typed].some((value) => value && 'Owens Corning Duration'.startsWith(value) && value.length < 'Owens Corning Duration'.length), 'the old text is erased');
    assert.ok([...typed].some((value) => value && 'GAF Timberline HDZ'.startsWith(value) && value.length < 'GAF Timberline HDZ'.length), 'the new text is typed');
    const done = log.findLast((row) => row.changing);
    assert.equal(done.product, 'GAF Timberline HDZ');
    assert.ok(reply >= done.t, 'the reply waits until the change has played');
  } finally { await browser.close(); }
});
