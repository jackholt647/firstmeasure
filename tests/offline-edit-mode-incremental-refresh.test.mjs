// GP-405 (GP-398): the offline project popover and the edit-mode bar are redrawn by background news (the 5 s pin poll
// while a project downloads, another editor's publish over realtime). Both compare what they draw first and patch in
// place; neither replaces its region with innerHTML (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const slice = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  return source.slice(from, source.indexOf(end, from + start.length));
};

test('the offline project popover patches in place and does nothing when nothing it draws changed', () => {
  const ui = read('platform-offline/offline-ui.js');
  const panel = slice(ui, 'function openProjectPanel() {', "window.addEventListener('fm:project-modal:hydrated'");
  assert.match(panel, /if \(panel\.__fmoDrawn === drawn\) return;/, 'unchanged: no DOM work');
  assert.match(panel, /if \(patch\) patch\(panel, /, 'patched, not replaced');
  assert.match(panel, /panel\.addEventListener\('click'/, 'one delegated listener, so patched buttons need no binding');
  assert.doesNotMatch(panel, /on: \{ click/, 'no per-button closures that a patch would lose');
  assert.match(ui, /setInterval\(\(\) => \{ if \(!document\.hidden && projectPin\(\)\.state === 'downloading'\) loadPins\(\); \}, 5000\)/);
});

test('the edit-mode bar is patched, never replaced, and skipped when unchanged', () => {
  const em = read('edit-mode/edit-mode.js');
  const draw = slice(em, 'function drawBar(html) {', '\n}\n');
  assert.match(draw, /if \(S\.barHtml === html && S\.bar\.childNodes\.length\) return;/);
  assert.match(draw, /PlatformUI\?\.patchChildren/);
  const render = slice(em, 'function render() {', '\nfunction onBarClick');
  assert.doesNotMatch(render, /S\.bar\.innerHTML/, 'render goes through drawBar');
  assert.match(em, /'ui_overlays\.changed', \(event\) => \{ onPublished\(event\)/);
});
