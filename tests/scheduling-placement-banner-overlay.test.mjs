// The Scheduling placement banner ("Pick a day for ...") floats over the calendar on every width and never makes it
// shorter; it animates in, except with reduced motion (GP-493).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulingCss, withCompactCss } from '../public/v1/tests/helpers/scheduling-source.mjs';

const css = withCompactCss(schedulingCss), lines = css.split('\n');

test('the banner is an overlay on every width', () => {
  assert.ok(lines.some((line) => line.startsWith('.dash-placement-banner{position:absolute')), 'no unconditional absolute .dash-placement-banner rule');
});

test('the month grid is never padded to make room for the banner', () => {
  const padded = lines.filter((line) => line.includes('--dash-banner-space') && /padding-bottom/.test(line) && !/\{ /.test(line));
  assert.ok(padded.length, 'scrolling grids still get room for their last row');
  for (const line of padded) assert.match(line, /\.prs-surface:not\(:has\(>\.prs-month\)\)/, line.trim());
});

test('the enter animation stops with reduced motion', () => {
  assert.match(css, /\.dash-placement-banner\.enter\{animation:dash-banner-in/);
  const reduced = schedulingCss.slice(schedulingCss.indexOf('@media(prefers-reduced-motion:reduce)'));
  assert.match(reduced, /^[^}]*\.dash-placement-banner\.enter \{ animation: none!important; \}/);
});
