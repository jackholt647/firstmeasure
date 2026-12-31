import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// GP-492: the event day-count menu is mounted on body. The portal's body font
// is Inter, which is not loaded, so a menu that inherits from body draws in the
// system font. It takes the pill's own font instead.
const source = readFileSync(new URL('../public/libraries/platform-schedule-view/platform-schedule-view.js', import.meta.url), 'utf8');

test('day-count menu does not inherit its font from body', () => {
  const rule = source.match(/\.prs-days-menu \{[^}]*\}/)?.[0] || '';
  assert.ok(rule, 'the .prs-days-menu rule exists');
  assert.doesNotMatch(rule, /font(?:-family)?:\s*inherit/);
});

test('day-count menu copies the pill font before it is shown', () => {
  const open = source.slice(source.indexOf('function openDaysMenu('), source.indexOf('doc.body.appendChild(menu)'));
  assert.match(open, /menu\.style\.fontFamily\s*=\s*view\.getComputedStyle\(anchor\)\.fontFamily/);
});
