// GP-348: the top bar's docked assistant. No title / threads / close bar, a close that animates like the open, a
// rounded see-through panel beside the tray over the projects map, the greeting opener, typing dots while it works,
// and moving to the other side keeps it open. Guards public/libraries/platform-assistant/platform-assistant.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SOURCE = readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8');

test('the docked assistant draws no head bar or close button', () => {
  assert.match(SOURCE, /\.fma-drawer\.fma-docked:not\(\[data-voice=true\]\) \.fma-head\{display:none;\}/);
  assert.doesNotMatch(SOURCE, /fma-dock-close/);
});

test('closing the docked assistant animates out before it is hidden', () => {
  assert.match(SOURCE, /\.fma-drawer\.fma-docked\.fma-dock-away\{opacity:0;/);
  assert.match(SOURCE, /drawer\.classList\.add\('fma-dock-away'\);\s*clearTimeout\(hideTimer\);\s*hideTimer = setTimeout\(/);
});

test('over the projects map it floats as a panel beside the tray', () => {
  assert.match(SOURCE, /\[data-fma-dock-edge="float"\]/);
  assert.match(SOURCE, /\.fma-drawer\.fma-docked\[data-edge=float\]\{[^}]*backdrop-filter:blur\(16px\)[^}]*border-radius:16px;/);
  assert.match(SOURCE, /--fma-dock-inset-left/);
  assert.match(SOURCE, /\[data-fma-dock-match\]/);
});

test('the top bar assistant opens on a greeting with three questions, and waits with typing dots', () => {
  assert.match(SOURCE, /'Hi, what can I help you with today\?'/);
  assert.match(SOURCE, /const OPENER_QUESTIONS = \[[^\]]+\];/);
  assert.equal(SOURCE.match(/const OPENER_QUESTIONS = \[([^\]]+)\];/)[1].split("', '").length, 3);
  assert.doesNotMatch(SOURCE, /<div class="fma-pending">/);
});

test('a settings change (moving sides) never closes an open docked assistant', () => {
  assert.match(SOURCE, /dockFollowTab\(\{ keepOpen:true \}\);/);
  assert.match(SOURCE, /else if \(!want && target\.isOpen\(\) && !keepOpen\) target\.close\(\);/);
});
