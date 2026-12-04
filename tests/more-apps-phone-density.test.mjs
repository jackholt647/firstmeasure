// GP-130: on a phone the More apps sheet left room for fewer tiles than it
// could. Its bottom padding added env(safe-area-inset-bottom), which the
// Android WebView still reports although MainActivity already pads it for the
// navigation bar (FM-535), so the bar was counted twice; tiles were 1.08 times
// as tall as wide; and an app with sub-views put its chevron in a row of its
// own under the name. The sheet now reads the window's real inset, a tile is as
// tall as its parts, and the chevron sits beside the name. GP-473: on every
// layout (desktop too), the chevron keeps its own room beside the name instead
// of a corner over it, and names stay on one line, shrinking to fit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const core = readFileSync(new URL('../public/portal/scripts/core.js', import.meta.url), 'utf8');
const pins = readFileSync(new URL('../public/libraries/left-column-pins/left-column-pins.js', import.meta.url), 'utf8');
const compactLines = (source) => source.split('\n').filter((line) => line.includes('.fm-advanced-apps-overlay.is-compact'));

test('the phone sheet takes its bottom inset from the window, not env()', () => {
  const rule = compactLines(core).find((line) => line.trim().startsWith('.fm-advanced-apps-overlay.is-compact{'));
  assert.ok(rule, 'compact overlay rule');
  assert.match(rule, /\.fm-advanced-apps-overlay\.is-compact\{padding:[^}]*var\(--fm-window-safe-bottom,env\(safe-area-inset-bottom,0px\)\)/);
  for (const line of compactLines(core)) {
    assert.doesNotMatch(line.replace(/var\(--fm-window-safe-bottom,env\(safe-area-inset-bottom,0px\)\)/g, ''), /safe-area-inset-bottom/, line.trim().slice(0, 120));
  }
});

test('a phone tile is as tall as its icon and two lines of name, not a ratio of its width', () => {
  assert.doesNotMatch(core, /--fm-advanced-tile-height', `\$\{Math\.round\(tile \* 1\.08\)\}px`/);
  assert.match(core, /const tileHeight = iconTop \+ iconSize \+ 4 \+ Math\.ceil\(labelSize \* 2\.3\) \+ 7;/);
  assert.match(core, /--fm-advanced-tile-height', `\$\{tileHeight\}px`/);
  // The label reserves exactly two lines of its own size (line-height 1.15).
  assert.match(core, /\.is-compact \.fm-advanced-app-open\{[^}]*min-height:calc\(var\(--fm-advanced-label-size,12px\) \* 2\.3\)/);
});

test('the sub-view chevron sits beside the name on every layout, never over it (GP-473)', () => {
  const rows = pins.split('\n');
  assert.ok(rows.some((line) => /^\s*\.fm-advanced-app-tile\.has-subviews\{[^}]*flex-flow:row wrap/.test(line)), 'tile lays the name and chevron out in one row on every layout');
  const toggle = rows.find((line) => line.trim().startsWith('.fm-advanced-app-subviews-toggle{'));
  assert.match(toggle || '', /position:relative/);
  assert.doesNotMatch(toggle || '', /position:absolute|right:|bottom:/);
  // The name gives the chevron its room, so they never overlap.
  assert.match(pins, /\.has-subviews>\.fm-advanced-app-open\{max-width:calc\(100% - var\(--fm-advanced-chevron\)/);
  // No fallback that puts the chevron back in the corner over a long name.
  assert.doesNotMatch(pins, /is-long-label/);
  assert.doesNotMatch(core, /is-long-label/);
});

test('names stay on one line and shrink to fit, never broken mid-word (GP-473)', () => {
  assert.match(core, /\.fm-advanced-app-open strong\{[^}]*white-space:nowrap/);
  for (const line of core.split('\n').filter((l) => l.includes('.fm-advanced-app-open strong'))) assert.doesNotMatch(line, /overflow-wrap:anywhere/);
  // One fit pass for both layouts, measured together after one reset.
  assert.equal(core.match(/fitAppLabels\(labelSize\);/g)?.length, 2, 'phone and desktop both fit their labels');
  assert.match(core, /const measured = labels\.map\(\(label\) => \[label\.scrollWidth, label\.clientWidth\]\);/);
  // Several words that would need a font below the floor wrap at a space.
  assert.match(core, /\.fm-advanced-app-open strong\.is-wrapped\{[^}]*white-space:normal/);
});

test('a closed sub-view list adds no blank space under the last row', () => {
  assert.ok(compactLines(pins).some((line) => /:not\(\.is-expanded\):not\(:has\(:focus-visible\)\) \.fm-advanced-app-subviews\{top:auto;bottom:0\}/.test(line)));
});
