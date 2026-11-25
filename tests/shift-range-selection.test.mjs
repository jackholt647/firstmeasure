// GP-240: a shift-click range in the shared gallery (Documents, Photos, Feed)
// cleared everything first, so picks made before the range were dropped. Pick
// A and B, click C, shift-click F must leave A, B and C..F selected. Every
// shift-range path adds the range to the selection and never clears it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');

// The code between a shift-range test and the line that adds the range.
function rangeBlocks(source, start, end) {
  const blocks = [];
  let at = source.indexOf(start);
  while (at >= 0) {
    const stop = source.indexOf(end, at);
    assert.ok(stop > at, `no "${end}" after "${start}"`);
    blocks.push(source.slice(at, stop));
    at = source.indexOf(start, stop);
  }
  return blocks;
}

test('the shared gallery adds a shift range to the selection', () => {
  const feed = read('libraries/apps/photos/feed.js');
  const blocks = [
    ...rangeBlocks(feed, 'event.shiftKey && state.selectionAnchorId', 'ids.slice(start, end + 1)'),
    ...rangeBlocks(feed, 'event.shiftKey && local.selectionAnchorId', 'ids.slice(start, end + 1)'),
  ];
  assert.equal(blocks.length, 3, 'toggleSelection, applySelection and the embedded gallery toggle');
  for (const block of blocks) assert.doesNotMatch(block, /\.clear\(\)/, block);
});

// The staff Customers list ships on the measure-internal lane: dev/customers-shift-range.test.cjs.
