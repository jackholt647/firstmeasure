// Opening another portal app slides its panel in (GP-530). These guard the shared entrance in core.js: it animates
// only transform and opacity (frontend performance), never plays on the first paint or a re-render, honours
// reduced motion, and an app can choose another one through its manifest entry's presentation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const core = readFileSync(new URL('../public/portal/scripts/core.js', import.meta.url), 'utf8');

test('the entrance keyframes animate transform and opacity only', () => {
  const frames = [...core.matchAll(/@keyframes fm-tabpanel-[a-z-]+\{((?:[^{}]*\{[^{}]*\})+)\}/g)];
  assert.ok(frames.length >= 2, 'slide and fade keyframes are declared');
  for (const [, body] of frames) {
    const properties = [...body.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(properties)].filter((name) => !['opacity', 'transform'].includes(name)), []);
  }
});

test('reduced motion turns the entrance off in CSS and in script', () => {
  assert.match(core, /@media\(prefers-reduced-motion:reduce\)\{\.fm-tabpanel\.active\.fm-tabpanel-enter\{animation:none\}\}/);
  const play = core.slice(core.indexOf('function playPortalTabEntrance('), core.indexOf('function activateTab('));
  assert.match(play, /prefers-reduced-motion: reduce/);
  assert.match(play, /document\.hidden/);
  assert.match(play, /classList\.remove\('fm-tabpanel-enter'\)/, 'the class (and its transform) leaves when the entrance ends');
});

test('only a switch to another app plays it, never the first paint or a re-render', () => {
  const activate = core.slice(core.indexOf('function activateTab('), core.indexOf('// Credits helper'));
  assert.match(activate, /if \(!isInitial && prevId && prevId !== id\) playPortalTabEntrance\(/);
  assert.equal(activate.match(/playPortalTabEntrance\(/g).length, 1);
});

test('an app picks fade or none with presentation.transition', () => {
  const pick = core.slice(core.indexOf('function portalTabTransition('), core.indexOf('let endPortalTabEntrance'));
  const portalTabTransition = new Function(`${pick}; return portalTabTransition;`)();
  assert.equal(portalTabTransition({ presentation: {} }), 'slide');
  assert.equal(portalTabTransition({ presentation: { transition: 'fade' } }), 'fade');
  assert.equal(portalTabTransition({ presentation: { transition: 'none' } }), 'none');
  assert.equal(portalTabTransition({ presentation: { transition: false } }), 'none');
  assert.equal(portalTabTransition(undefined), 'slide');
});
