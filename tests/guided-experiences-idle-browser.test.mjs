// A guide on screen leaves the page idle (GP-451, docs/architecture/frontend-performance.md). The overlay tour's ring
// and spotlight and the agentic tutorial's ring follow their target only when something can have moved it (a scroll,
// a resize, the page drawing), never with a frame loop, and their pulse animates only opacity (on the compositor):
// with nothing moving no requestAnimationFrame callback runs. Runs guided-experiences.js in headless Chrome (CHROME_PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const GUIDES = readFileSync(new URL('../public/libraries/guided-experiences/guided-experiences.js', import.meta.url), 'utf8');

// A page with a scrolling pane holding the target, counting every requestAnimationFrame callback it runs.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script>
  const raf = window.requestAnimationFrame; window.rafs = 0;
  window.requestAnimationFrame = function (callback) { return raf.call(this, (time) => { window.rafs++; callback(time); }); };
</script></head><body style="margin:0;font:14px Arial">
  <div id="pane" style="position:absolute;left:40px;top:40px;width:500px;height:400px;overflow:auto">
    <div id="list"><div style="height:120px">Above</div><button id="views" style="width:120px;height:32px">Views</button><div style="height:1200px">Below</div></div>
  </div></body></html>`;

async function open(t) {
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://idle.test/**', (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
  await page.goto('https://idle.test/');
  await page.evaluate(() => {
    window.__APP = { userOrgId: 'o', userId: 'u' };
    window.Portal = { navigation: { read: () => ({ tab: 'portal.stats' }) } };
    const text = (key, value) => ({ key, text: value });
    window.tours = [{ id: 'stats.tab_tutorial', version: 1, kind: 'agentic_tutorial', scope: 'person', tab: 'portal.stats', title: text('gx_t', 'Tour'), replayable: true, variant: { id: 'tour' },
      triggers: [{ kind: 'manual' }], completion: { then: [] }, steps: [{ id: 'views', targets: ['#views'], placement: 'auto', title: text('gx_v', 'Views'), body: text('gx_vb', 'About views.'), advance: 'next', wait_ms: 800 }] }];
    window.fetch = async (url) => new Response(JSON.stringify({ ok: true, ...(String(url).includes('/experiences?') ? { reveals: [], experiences: window.tours } : {}) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  await page.addScriptTag({ content: GUIDES });
  return { page, errors };
}
// rAF callbacks run while nothing moves, after the guide has settled.
const idleFrames = async (page) => { await page.waitForTimeout(700); const before = await page.evaluate(() => window.rafs); await page.waitForTimeout(1000); return page.evaluate((before) => window.rafs - before, before); };
const ringOff = (page, ring, pad) => page.evaluate(({ ring, pad }) => {
  const r = document.querySelector(ring).getBoundingClientRect(), t = document.getElementById('views').getBoundingClientRect();
  return Math.max(Math.abs(r.left - (t.left - pad)), Math.abs(r.top - (t.top - pad)), Math.abs(r.width - (t.width + 2 * pad)));
}, { ring, pad });
// What the guide animates for ever: only opacity, which runs on the compositor (an animated box-shadow redraws each frame).
const endless = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity)
  .flatMap((a) => a.effect.getKeyframes().flatMap((frame) => Object.keys(frame).filter((key) => !['offset', 'easing', 'composite', 'computedOffset'].includes(key)))));

// `settle`: the agentic ring eases to its new place (.35 s); the overlay's jumps.
async function follows(page, ring, pad, settle = 150) {
  assert.ok(await ringOff(page, ring, pad) < 2, 'the ring is on its target');
  assert.equal(await idleFrames(page), 0, 'no animation frame runs while nothing moves');
  // The pane scrolls: the ring follows, then the page is idle again.
  await page.evaluate(() => { document.getElementById('pane').scrollTop = 80; });
  await page.waitForTimeout(settle);
  assert.ok(await ringOff(page, ring, pad) < 2, 'the ring followed the scrolled target');
  // The page draws a bar above it (no scroll, no resize of the target).
  await page.evaluate(() => { const bar = document.createElement('div'); bar.style.height = '60px'; document.getElementById('list').prepend(bar); });
  await page.waitForTimeout(settle);
  assert.ok(await ringOff(page, ring, pad) < 2, 'the ring followed the target the page moved');
  assert.equal(await idleFrames(page), 0, 'idle again once it stopped moving');
  assert.deepEqual([...new Set(await endless(page))], ['opacity'], 'the pulse animates opacity only');
}

test('an overlay tour step on screen runs no frame loop, and its ring follows a scrolled or moved target', async (t) => {
  const { page, errors } = await open(t);
  await page.evaluate(() => { void FirstMateGuides.overlay.run([{ id: 'a', title: { text: 'Views' }, body: { text: 'About views.' }, targets: ['#views'], placement: 'auto', advance: 'next' }]); });
  await page.waitForSelector('.gx-ov-ring:not([hidden])');
  await follows(page, '.gx-ov-ring', 6);
  assert.deepEqual(errors, []);
});

test('an agentic tutorial ring runs no frame loop, follows its target, and makes way for the spotlight', async (t) => {
  const { page, errors } = await open(t);
  await page.evaluate(() => {
    // The tab's conversation, as far as the tour uses it: it says each step's line.
    FirstMateGuides.registerChat('portal.stats', async () => ({ say: async () => {}, post() {} }));
    void FirstMateGuides.play('stats.tab_tutorial');
  });
  await page.waitForSelector('.gx-at-ring:not([hidden])');
  await page.waitForTimeout(500);
  await follows(page, '.gx-at-ring', 5, 600);
  await page.evaluate(() => dispatchEvent(new CustomEvent('fm:navigator:spotlight')));
  await page.waitForFunction(() => document.querySelector('.gx-at-ring').hidden);
  assert.equal(await idleFrames(page), 0);
  assert.deepEqual(errors, []);
});
