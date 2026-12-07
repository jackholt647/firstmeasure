// GP-404 (GP-398): the background refreshes of Financials, Invoices, Contacts and Equipment compare what they read
// with what is drawn and patch only what changed; they never redraw the app and show no loading state
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/apps/${path}`, import.meta.url), 'utf8');
const body = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  const indent = source.slice(source.lastIndexOf('\n', start) + 1, start);
  return source.slice(start, source.indexOf(`\n${indent}}\n`, start));
};

test('Financials: the 30 s tick and fm:* events patch, compare drawn data and wait while something is open', () => {
  const app = read('financials/app.js');
  assert.match(app, /const scheduleRefresh = \(\) => \{ if \(state\.active && !state\.loading\) load\(\{ silent:true, background:!!state\.data \}\); \};/);
  assert.match(app, /if \(options\.background && state\.data\) \{ state\.error = null; refreshInPlace\(\); \} else render\(\);/);
  const refresh = body(app, 'refreshInPlace');
  assert.match(refresh, /if \(drawnKey\(\) === state\.drawnKey \|\| refreshBusy\(\)\) return;/, 'nothing changed or busy, nothing touched');
  assert.match(refresh, /patch\(root, appHtml\(viewBodyHtml\(\)\), \{ key:patchKey, added:/);
  assert.doesNotMatch(refresh, /innerHTML/);
  assert.match(app, /const drawnKey = \(\) => JSON\.stringify\(state\.data, \(key, value\) => key === 'asOf' \? undefined : value\);/, 'the read time is not drawn');
  assert.match(app, /const refreshBusy = \(\) => state\.filtersOpen \|\|/, 'settings open in the shared window outside the app, so they do not hold a patch (GP-621)');
  // The payments widget lives inside its host, which a patch keeps.
  assert.match(app, /data-fn-widget="\$\{esc\(state\.view\)\}" data-patch-opaque/);
  assert.match(body(app, 'mountWidget'), /host\.replaceChildren\(state\.widget\.element\)/);
  assert.match(app, /function bind\(scope = root\)\{/);
});

test('Invoices: a silent read patches the rows that changed and keeps the view on an error', () => {
  const app = read('invoices/app.js');
  assert.match(app, /if \(options\.silent\) refreshInPlace\(\); else render\(\);/);
  assert.match(app, /if \(options\.silent && state\.error && state\.loadedAt\) state\.error = null;/);
  const refresh = body(app, 'refreshInPlace');
  assert.match(refresh, /if \(drawnKey\(\) === state\.drawnKey\) return;/);
  assert.match(refresh, /patch\(root, shellHtml\(\), \{ key:patchKey, added:/);
  assert.doesNotMatch(refresh, /innerHTML/);
  assert.match(app, /if \(paymentsSetupPending\(\) !== before && !state\.loading\) refreshInPlace\(\);/);
  assert.match(app, /split\('\?'\)\[0\]/, 'link signatures are not a change');
});

test('Contacts: fm:projects:refresh and fm:contact-tags:updated reload in the background and patch the results', () => {
  const app = read('contacts/app.js');
  assert.match(app, /'fm:projects:refresh', \(\) => \{\n\s+state\.loadedAt = 0;\n\s+if \(state\.root\) loadData\(\{ force: true, background: true \}\)/);
  assert.match(app, /'fm:contact-tags:updated',\(\)=>\{if\(state\.root\)loadData\(\{force:true,background:true\}\)/);
  const load = body(app, 'loadData');
  assert.match(load, /if \(!background\) render\(\);/, 'no loading render before a background read');
  assert.match(load, /if \(background\) patchResults\(\); else render\(\);/);
  const patch = body(app, 'patchResults');
  assert.match(patch, /if \(drawnKey\(\) === state\.drawnKey\) return;/);
  assert.match(patch, /patch\(root, resultsHtml\(\), \{ key:\(node\) => node\.dataset\?\.ctContact/);
  assert.doesNotMatch(patch, /innerHTML/);
});

test('Equipment: fm:equipment:changed reloads the fleet in the background and patches its body', () => {
  const app = read('equipment/app.js');
  assert.match(app, /if \(state\.view === 'fleet'\) void loadFleet\(\{ force:true, background:true, catalog:true \}\);/);
  const load = body(app, 'loadFleet');
  assert.match(load, /if \(!background\) render\(\);/, 'no loading render before a background read');
  assert.match(load, /if \(background\) patchFleet\(\); else render\(\);/);
  const patch = body(app, 'patchFleet');
  assert.match(patch, /if \(fleetKey\(\) === state\.fleetKey\) return;/);
  assert.match(patch, /patch\(body, fleetHtml\(\), \{ key:\(node\) => node\.dataset\?\.eqOpen/);
  assert.doesNotMatch(patch, /innerHTML/);
  assert.match(app, /function bindEvents\(scope = root\)\{/);
});
