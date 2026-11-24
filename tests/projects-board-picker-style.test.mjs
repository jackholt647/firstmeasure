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
const PICKER = /\.v-stages-summary|\.v-board-trigger|\.v-board-menu|\.v-board-option(?!-dot)|\.v-board-unused/;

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
  assert.ok(rules.some((rule) => rule.selector === 'select.v-board-trigger option' && /background:#fff/.test(rule.body)));
  assert.ok(rules.some((rule) => rule.selector === '.v-stages-summary' && /background:#fff/.test(rule.body)));
});
