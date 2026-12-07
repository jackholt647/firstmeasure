// The document's "Working on your document…" pill (libraries/doc-agent-live) in the expanded agentic workspace
// (flows/agentic.js, GP-383): the header's buttons (Edit manually, the widget tabs, Edit agent, close) float over the
// pane's top, so the pill goes under them; at its own top:12px it was drawn behind them and could not be read (GP-612).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const live = fs.readFileSync(path.join(root, 'public/libraries/doc-agent-live/doc-agent-live.js'), 'utf8');
const agentic = fs.readFileSync(path.join(root, 'public/libraries/flows/agentic.js'), 'utf8');

test('the pill takes its top from --fm-dal-top, 12px by default', () => {
  assert.match(live, /\.fm-dal-pill\{position:absolute;top:var\(--fm-dal-top,12px\);/);
});

test('the expanded workspace puts a pane\'s pill under its floating header', () => {
  assert.match(agentic, /\.fmaf:not\(\.is-phone\)\[data-layout=expanded\] \.fmaf-ws:not\(\[data-side=right\]\) \.fmaf-pane\{--fm-dal-top:calc\(var\(--fmaf-head-h,62px\) \+ 6px\)\}/);
  // The pane runs up under the header by its measured height; the pill's offset uses the same measure.
  assert.match(agentic, /\.fma-ws-content\{margin-top:calc\(-1 \* var\(--fmaf-head-h,62px\)\)\}/);
});
