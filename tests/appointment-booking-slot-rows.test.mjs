// The New appointment dialog's time list has a fixed height and scrolls. Its rows must size to
// their content: with plain auto rows the grid squeezes every row to the slot's min-height once
// the list overflows, and a two-line slot ("10:00 AM – 2:00 PM arrival" + "2 available") spills
// onto the slot below (GP-182).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const css = fs.readFileSync(path.join(root, 'public/libraries/appointment-booking/booking.css'), 'utf8');

test('the fixed-height slot grid sizes its rows to their content', () => {
  const rule = css.match(/#fm-booking-dialog \.fm-availability \.fmle-slots\{([^}]*height:\d+px[^}]*)\}/);
  assert.ok(rule, 'fixed-height slot grid rule');
  assert.match(rule[1], /display:grid/);
  assert.match(rule[1], /grid-auto-rows:max-content/);
});

test('no slot rule caps the slot height or clips it', () => {
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\.fmle-slot(?![s\w-])/.test(selector)) continue;
    assert.doesNotMatch(body, /(^|;)(height|max-height):\s*\d/, `${selector.trim()}{${body}}`);
    assert.doesNotMatch(body, /(^|;)overflow(-y)?:\s*hidden/, `${selector.trim()}{${body}}`);
  }
});
