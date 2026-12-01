// GP-398 / GP-405: the To Do list's reloads (the tray's 30 s poll, focus, visibility and fm:work:updated) patch the
// rows that changed and never rebuild the list or its composer (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const items = readFileSync(new URL('../public/libraries/platform-action-items/platform-action-items.js', import.meta.url), 'utf8');
const tray = readFileSync(new URL('../public/libraries/platform-action-items/todo-tray.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = items.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return items.slice(start, items.indexOf('\n    }\n', start));
};

test('the tray reloads in the background', () => {
  assert.match(tray, /const reload=\(\)=>\{[^\n]*controller\?\.load\?\.\(\{quiet:true,background:true\}\)/);
  assert.match(items, /renderItems\(result\.items \|\| result\.action_items \|\| \[\], \{ background: loadOptions\.background === true \}\)/);
});

test('a list on screen is patched: the composer is kept and only new rows animate', () => {
  const render = body('renderItems');
  assert.match(render, /if \(!patching\) appendComposer\(shell\);/, 'no second composer');
  assert.match(render, /if \(patching\) \{\s*patchItems\(drawn, shell, renderOptions\);\s*return;\s*\}/, 'patches before any replaceChildren');
  const patchItems = body('patchItems');
  assert.doesNotMatch(patchItems, /innerHTML|replaceChildren\(next\);\s*$/m);
  assert.match(patchItems, /return `item:\$\{node\.dataset\.actionItemId\}`/, 'rows keyed by item id');
  assert.match(patchItems, /old\.paiSignature === node\.paiSignature \|\| \(renderOptions\.background && inUse\(old\)\)/, 'unchanged or in-use rows stay');
  assert.match(patchItems, /inserted\.forEach\(\(stack\) => stack\.querySelector\('\.pai-row'\)\?\.classList\.add\('pai-row-enter'\)\)/, 'only new rows animate');
  assert.match(items, /stack\.paiSignature = rowSignature\(item, row\);/);
});

test('a failed quiet reload leaves the list alone', () => {
  assert.match(items, /if \(!loadOptions\.quiet \|\| !drawnShell\(\)\?\.querySelector\('\.pai-items > :not\(\.pai-state\)'\)\) renderState\(/);
});
