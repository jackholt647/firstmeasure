// The Scheduling placement banner ("Click a day to place …") floats over the
// calendar on every width and never makes it shorter; it and the picked rail
// item animate in, except with reduced motion (GP-493).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/apps/scheduling/app.js'), 'utf8');
const lines = source.split('\n');

test('the banner is an overlay on every width, not only wide windows', () => {
  const overlay = lines.find((line) => line.trim().startsWith('.dash-schedule-card>.dash-placement-banner{position:absolute'));
  assert.ok(overlay, 'no unconditional absolute .dash-schedule-card>.dash-placement-banner rule');
  for (const line of lines.filter((l) => l.includes('notPhoneCss(') && l.includes('dash-placement-banner'))) {
    assert.doesNotMatch(line, /position:absolute/, 'the overlay must not be limited to wide windows');
  }
});

test('the month grid is never padded to make room for the banner', () => {
  const padded = lines.filter((line) => /dash-placement-banner\)[^{]*\{[^}]*padding-bottom/.test(line));
  assert.ok(padded.length, 'scrolling grids still get room for their last row');
  for (const line of padded) assert.match(line, /\.prs-surface:not\(:has\(>\.prs-month\)\)/, line.trim());
});

test('the enter animations stop with reduced motion', () => {
  assert.match(source, /\.dash-placement-banner\.enter\{animation:dash-banner-in/);
  assert.match(source, /\.dash-appt-tile\.selected\.select-enter\{animation:dash-select-tile/);
  const reduced = lines.find((line) => line.includes('prefers-reduced-motion') && line.includes('.select-enter'));
  assert.ok(reduced && /\.dash-placement-banner\.enter/.test(reduced) && /animation:none/.test(reduced));
});
