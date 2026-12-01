// GP-398 / GP-405: the dev console's background refreshes (the dev tray's 20-second read, and the sections redrawn by
// realtime events, timers and fm:* events) patch what changed; they never set innerHTML on a section or list
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../public/libraries/dev-console/${file}`, import.meta.url), 'utf8');

test('the console hands sections one patch helper over PlatformUI.patchChildren, keyed by data-dc-key', () => {
  const console = read('dev-console.js');
  assert.match(console, /export function patch\(target, html, options = \{\}\) \{/);
  assert.match(console, /patchChildren\(target, html, \{ key: \(node\) => node\.dataset\?\.dcKey \?\? null/);
  assert.match(console, /toast, phone, patch, VERSION \}/);
  const version = /const VERSION = '([^']+)'/.exec(console)[1];
  assert.match(readFileSync(new URL('../public/portal/signup-sandbox/devbar.js', import.meta.url), 'utf8'), new RegExp(`dev-console\\.js\\?v=${version}`), 'the loader asks for this version');
});

test('sections redrawn in the background patch, never set root.innerHTML', () => {
  for (const file of ['config-library', 'org-state', 'comms', 'push-queue', 'live-layer']) {
    const source = read(`sections/${file}.js`);
    assert.doesNotMatch(source, /root\.innerHTML\s*=/, `${file}: no root.innerHTML`);
    assert.match(source, /patch\(root, /, `${file}: patches its root`);
  }
});

test('comms keeps the customer reply being typed and the chosen channel, and binds its buttons once', () => {
  const comms = read('sections/comms.js');
  assert.match(comms, /data-comms-text data-patch-opaque/);
  assert.match(comms, /const channel = root\.querySelector\('\[data-comms-channel\]'\)\?\.value/);
  assert.doesNotMatch(comms, /querySelector\('\[data-comms-(onboard|simulate)\]'\)\?\.addEventListener/);
  assert.match(comms, /root\.addEventListener\('click'/);
});

test('push queue keeps an opened rejection reason open', () => {
  assert.match(read('sections/push-queue.js'), /<details\$\{opened\.has\(key\(s\)\) \? ' open' : ''\}>/);
});

test('the dev tray reads quietly on its timer and patches its list by issue key', () => {
  const tray = read('quick-tray.js');
  assert.match(tray, /setInterval\(\(\) => \{ if \(!document\.hidden\) refresh\(\{ quiet: true \}\); \}, REFRESH_MS\)/);
  assert.match(tray, /if \(!quiet \|\| drawnKey\(\) !== before\) render\(\);/, 'no redraw when nothing drawn changed');
  assert.match(tray, /if \(select\.fmQtOptions !== choices\)/, 'an open select is not rebuilt');
  assert.match(tray, /patchChildren\(list, tabs \+ body \+ signedOut, \{ key: \(node\) => node\.dataset\?\.qtKey \?\? null \}\)/);
  assert.match(tray, /<div class="fm-qt-detail" data-patch-opaque><\/div>/, 'an expanded issue keeps its loaded description');
  assert.match(tray, /<li data-qt-key="\$\{esc\(issue\.key\)\}"/);
});
