// GP-405 (GP-398): App Studio's background refreshes (the turn stream and 3 s poll, the app's realtime topic, console
// events) patch what changed and never rebuild the conversation, the preview bar or a panel behind a spinner
// (docs/architecture/incremental-refresh.md). Source guards, plus reconcile() itself in Chrome when CHROME_PATH is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const studio = readFileSync(new URL('../public/libraries/apps/app-studio/studio.js', import.meta.url), 'utf8');
const panels = readFileSync(new URL('../public/libraries/apps/app-studio/panels.js', import.meta.url), 'utf8');
const body = (source, signature) => {
  const start = source.indexOf(signature);
  assert.ok(start > 0, signature);
  return source.slice(start, source.indexOf('\n    }\n', start));
};

test('the conversation is patched by turn and step, never filled again', () => {
  const feed = body(studio, 'function drawFeed(');
  assert.doesNotMatch(feed, /fill\(feed/, 'no rebuild of the feed');
  assert.match(feed, /reconcile\(feed, items\)/);
  assert.match(feed, /key: `user:\$\{key\}`/);
  assert.match(feed, /turnBlock\(`turn:\$\{key\}`/);
  // A just-sent turn uses the same keys as once it is listed, so its steps survive the first poll.
  assert.match(feed, /key: `user:\$\{ws\.live\.id\}`/);
  assert.match(feed, /turnBlock\(`turn:\$\{ws\.live\.id\}`/);
  const steps = body(studio, 'function patchWorklog(');
  assert.match(steps, /reconcile\(list, steps\.map\(\(step, index\) => \(\{ key: step\.id/, 'steps keyed by id');
  assert.match(steps, /build: \(\) => stepNode\(step\)/, 'a step picture is asked for only when its step is new or changed');
});

test('the conversations list and top bar change only what changed', () => {
  assert.match(body(studio, 'function drawThreads('), /reconcile\(threadList,/);
  assert.doesNotMatch(body(studio, 'function drawThreads('), /fill\(threadList/);
  assert.match(body(studio, 'function drawTop('), /if \(topKey && top\.__apsKey === topKey\) return;/);
});

test('a background refresh keeps the preview bar and its project selector, and shows no spinner', () => {
  const refresh = body(panels, 'function refresh(');
  assert.match(refresh, /if \(previewBarKey\(\) !== state\.previewBarKey\) drawPreviewBar\(\);/);
  assert.match(refresh, /!state\.handle && previewReady\(\)/, 'waiting for a project is not a reason to remount');
  assert.match(refresh, /QUIET\[state\.tab\]/);
  assert.doesNotMatch(refresh, /DRAW\[state\.tab\]/);
  assert.match(panels, /const QUIET = \{ files: \(\) => drawFiles\(\{ quiet: true \}\), history: \(\) => drawHistory\(\{ quiet: true \}\), console: \(\) => drawConsole\(\), publish: \(\) => drawPublish\(\{ quiet: true \}\), access: \(\) => drawAccess\(\{ quiet: true \}\), settings: \(\) => drawSettings\(\{ quiet: true \}\) \};/);
  assert.match(body(panels, 'async function drawPublish('), /if \(options\.quiet && \(key === state\.publishKey \|\| inUse\(panel\)\)\) return;/);
  assert.match(body(panels, 'async function drawAccess('), /if \(options\.quiet && \(key === state\.accessKey \|\| inUse\(panel\)\)\) return;/);
  assert.match(body(panels, 'async function drawSettings('), /if \(options\.quiet && \(key === state\.settingsKey \|\| focusIn\(panel\) \|\| edited\)\) return;/);
  assert.match(body(panels, 'async function drawFiles('), /if \(options\.quiet && \(state\.editing \|\| JSON\.stringify\(tree\) === JSON\.stringify\(state\.tree\)\)\) return;/);
  assert.match(body(panels, 'async function drawHistory('), /if \(options\.quiet && state\.diff\) return;/);
  assert.match(body(panels, 'async function drawHistoryList('), /reconcile\(list, rows\)/);
});

test('the console appends, and a log line does not ask for the build again', () => {
  const draw = body(panels, 'async function drawConsole(');
  assert.doesNotMatch(draw, /fill\(panel/);
  assert.match(draw, /reconcile\(list, rows\)/);
  assert.match(draw, /key: entry,/, 'log lines keyed by the entry itself');
  assert.match(panels, /if \(state\.tab === 'console'\) void drawConsole\(\{ logsOnly: true \}\);/);
});

const CHROME = process.env.CHROME_PATH || '';
test('reconcile keeps unchanged nodes, rebuilds changed ones, removes and orders', { skip: !CHROME || !existsSync(CHROME) ? 'CHROME_PATH not set' : false }, async () => {
  const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
  const source = studio.slice(studio.indexOf('  function reconcile('), studio.indexOf('  const icon = (name, extra)'));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate((code) => {
      const reconcile = new Function(`${code}; return reconcile;`)();
      const parent = document.createElement('div');
      parent.append(document.createElement('i')); // a spinner left by a user action
      let built = 0;
      const item = (key, sig, update) => ({ key, sig, update, build: () => { built += 1; const node = document.createElement('p'); node.textContent = `${key}:${sig}`; return node; } });
      reconcile(parent, [item('a', '1'), item('b', '1'), item('c', '1')]);
      const [a, b, c] = parent.children;
      a.__mark = 'kept';
      built = 0;
      const unchanged = reconcile(parent, [item('a', '1'), item('b', '1'), item('c', '1')]);
      const noWork = built;
      reconcile(parent, [item('c', '1'), item('a', '1'), item('b', '2'), item('d', '1')]);
      let patched = 0;
      reconcile(parent, [item('c', '1'), item('a', undefined, () => { patched += 1; return true; }), item('d', '1')]);
      return { spinnerGone: !parent.querySelector('i'), unchanged, noWork, order: [...parent.children].map((node) => node.textContent), aKept: parent.children[1] === a && a.__mark === 'kept', cKept: parent.children[0] === c, bGone: !b.isConnected, patched };
    }, source);
    assert.deepEqual(result, { spinnerGone: true, unchanged: false, noWork: 0, order: ['c:1', 'a:1', 'd:1'], aKept: true, cKept: true, bGone: true, patched: 1 });
  } finally { await browser.close(); }
});
