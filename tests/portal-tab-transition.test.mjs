// Opening another portal app populates it (GP-530): the panel fades in and its pieces rise into place in a wave.
// These guard the shared entrance in core.js: it moves only opacity and `translate` through Web Animations (frontend
// performance), never plays on the first paint or a re-render, honours reduced motion, an app can choose another
// through its manifest entry's presentation, and the pieces are the app's real blocks (headless Chrome: CHROME_PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const core = readFileSync(new URL('../public/portal/scripts/core.js', import.meta.url), 'utf8');
const between = (from, to) => core.slice(core.indexOf(from), core.indexOf(to));
const entrance = between('function portalTabTransition(', '  function activateTab(');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('the entrance animates opacity and translate only, and leaves nothing behind', () => {
  const keyframes = [...entrance.matchAll(/\.animate\(\[([\s\S]*?)\]\s*,/g)].map((match) => match[1]);
  assert.ok(keyframes.length >= 2, 'the panel and its pieces animate');
  for (const body of keyframes) {
    const properties = [...body.matchAll(/([a-zA-Z]+)\s*:/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(properties)].filter((name) => !['opacity', 'translate'].includes(name)), []);
  }
  assert.doesNotMatch(entrance, /fill:\s*'(forwards|both)'/, 'no animation keeps its end state');
  assert.doesNotMatch(entrance, /classList\.add\(/, 'no class is left on the page');
});

test('reduced motion and hidden documents skip it', () => {
  const play = between('function playPortalTabEntrance(', '  function activateTab(');
  assert.match(play, /prefers-reduced-motion: reduce/);
  assert.match(play, /document\.hidden/);
});

test('only a switch to another app plays it, never the first paint or a re-render', () => {
  const activate = between('function activateTab(', '// Credits helper');
  assert.match(activate, /if \(!isInitial && prevId && prevId !== id\) playPortalTabEntrance\(panelEl, t\)/);
  assert.equal(activate.match(/playPortalTabEntrance\(/g).length, 1);
  assert.ok(activate.indexOf('playPortalTabEntrance(') > activate.indexOf('handle?.setActive?.(true)'), 'after the app updates');
});

test('an app picks fade or none with presentation.transition', () => {
  const portalTabTransition = new Function(`${between('function portalTabTransition(', 'const PORTAL_ENTRANCE')}; return portalTabTransition;`)();
  assert.equal(portalTabTransition({ presentation: {} }), 'populate');
  assert.equal(portalTabTransition({ presentation: { transition: 'fade' } }), 'fade');
  assert.equal(portalTabTransition({ presentation: { transition: 'none' } }), 'none');
  assert.equal(portalTabTransition({ presentation: { transition: false } }), 'none');
  assert.equal(portalTabTransition(undefined), 'populate');
});

test('the pieces are the header parts and the rows in view, not wrappers or what is below the fold', async () => {
  const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
    const rows = Array.from({ length: 40 }, (_, index) => `<div class="row" id="r${index}" style="height:40px">Row ${index}</div>`).join('');
    await page.setContent(`<div id="panel" style="height:600px;overflow:hidden"><div class="shell"><div class="wrap">
      <header id="head" style="display:flex;height:60px"><div id="title" style="width:200px">Title</div><div id="tools" style="width:300px">Tools</div></header>
      <main id="body"><div id="list">${rows}</div></main><style>.x{}</style></div></div></div>`);
    const result = await page.evaluate((source) => {
      const pick = new Function(`${source}; return portalEntrancePieces;`)();
      return pick(document.getElementById('panel')).pieces.map(({ node }) => node.id);
    }, between('const PORTAL_ENTRANCE', 'let endPortalTabEntrance'));
    assert.deepEqual(result.slice(0, 2), ['title', 'tools']);
    assert.ok(result.includes('r0') && result.includes('r12'), 'rows in view are pieces');
    assert.ok(!result.includes('r20'), 'rows below the fold are not');
    assert.ok(!result.some((id) => ['head', 'body', 'list', ''].includes(id)), 'wrappers are walked through');
  } finally {
    await browser.close();
  }
});
