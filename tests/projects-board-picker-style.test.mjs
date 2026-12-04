// The My Projects department and board pickers (#vWorkBoardSummary) are a plain white
// dropdown: the selected board's colour never tints their border, background, text,
// hover or focus ring, nor the department <select>'s options. Only the board dots in
// the boards menu carry a board's colour (GP-192).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const viewer = fs.readFileSync(path.join(root, 'public/libraries/apps/projects/viewer.js'), 'utf8');
const rules = [...viewer.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const PICKER = /\.v-stages-summary|\.v-board-trigger|\.v-dept-picker|\.v-board-menu|\.v-board-option(?!-dot)|\.v-board-unused/;

test('the board colour no longer reaches the picker', () => {
  assert.doesNotMatch(viewer, /--board-color/);
});

test('picker chrome uses no per-board colour; only the board dot does', () => {
  const picker = rules.filter((rule) => PICKER.test(rule.selector) && !/\.v-board-option-dot/.test(rule.selector));
  assert.ok(picker.length > 5, 'picker rules found');
  for (const { selector, body } of picker) assert.doesNotMatch(body, /--option-color|--board-color/, `${selector}{${body}}`);
  assert.ok(rules.some((rule) => /\.v-board-option-dot/.test(rule.selector) && /--option-color/.test(rule.body)), 'board dot keeps its colour');
});

test('the department select opens a white list and the summary is white', () => {
  assert.ok(rules.some((rule) => /(^|\})\s*\.v-dept-picker option$/.test(rule.selector) && /background:#fff/.test(rule.body)));
  assert.ok(rules.some((rule) => rule.selector === '.v-stages-summary' && /background:#fff/.test(rule.body)));
});

// GP-495: the department select has its own style, as wide as the department it shows; the board button's
// width:100% and padding stretched it to half the picker and left a stray native piece at its end.
test('the department select is sized to its content, not the board button', () => {
  assert.match(viewer, /select\.className = 'v-dept-picker';/);
  assert.doesNotMatch(viewer, /select\.className = 'v-board-trigger'/);
  assert.doesNotMatch(viewer, /select\.style\.(appearance|maxWidth)/);
  const own = rules.find((rule) => /(^|\*\/)\s*\.v-dept-picker$/.test(rule.selector));
  assert.ok(own, 'own rule');
  assert.match(own.body, /appearance:none/);
  assert.match(own.body, /field-sizing:content/);
  assert.match(own.body, /flex:0 1 auto/);
  assert.doesNotMatch(own.body, /width:100%/);
});
