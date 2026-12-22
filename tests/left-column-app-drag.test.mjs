import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// GP-719: dragging an app up or down the left column (More apps open) hid the pinned views while dragging, so the
// rows under the pointer moved up, and the views came back on drop and pushed the app below where it was let go.
const core = readFileSync(new URL('../public/portal/scripts/core.js', import.meta.url), 'utf8');
const pins = readFileSync(new URL('../public/libraries/left-column-pins/left-column-pins.js', import.meta.url), 'utf8');
const body = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf('\n  }\n', start));
};

test('pinned views stay shown while an app is dragged', () => {
  assert.doesNotMatch(core, /fm-sidebar-apps-reordering \.fm-link-subview\s*\{\s*display:\s*none/);
});

test('a dragged app moves among every row of the column, pinned views included', () => {
  const move = body(core, 'moveSidebarAppDrag');
  assert.match(move, /sidebarColumnLinks\(\)/);
  assert.doesNotMatch(move, /sidebarAppLinks\(\)/);
});

test('the drop saves the pinned views where they are shown, keyed by view, then the apps order', () => {
  const end = body(core, 'endSidebarAppDrag');
  assert.match(end, /FirstMateLeftColumnPins\?\.saveColumnPlaces\?\.\(\)/);
  assert.ok(end.indexOf('saveColumnPlaces') < end.indexOf('saveSidebarAppOrder'));
  assert.match(pins, /\n    saveColumnPlaces,\n/, 'the pins library exposes saveColumnPlaces');
  // Places are keyed by the pin's key (app:view id), never its label, so two views both called "My projects" differ.
  assert.match(body(pins, 'saveColumnPlaces'), /node\.dataset\.subviewKey/);
});
