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

test('the department menu is the board menu and white, and the summary is white', () => {
  assert.ok(rules.some((rule) => /(^|\})\s*\.v-board-menu$/.test(rule.selector) && /background:#fff/.test(rule.body)));
  assert.match(viewer, /class="v-board-menu v-dept-menu" id="vWorkDepartmentMenu"/);
  assert.ok(rules.some((rule) => rule.selector === '.v-stages-summary' && /background:#fff/.test(rule.body)));
});

// GP-495: the department picker has its own width, as wide as the department it shows, never the board
// button's full width. GP-560: it is the board picker's own dropdown (button and menu), not a native select.
test('the department picker is the custom dropdown, sized to its content', () => {
  assert.doesNotMatch(viewer, /createElement\('select'\)/);
  assert.doesNotMatch(viewer, /className = 'v-dept-picker'/);
  assert.match(viewer, /class="v-board-trigger v-dept-picker\$\{/);
  const own = rules.find((rule) => /(^|\*\/)\s*\.v-dept-picker$/.test(rule.selector));
  assert.ok(own, 'own rule');
  assert.match(own.body, /flex:0 1 auto/);
  assert.match(own.body, /width:auto/);
  assert.match(own.body, /max-width:240px/);
});

// GP-560: inside the header (the Map header's glass is its own stacking context) a menu went behind the docked
// assistant. Open, both menus are popovers in the top layer, placed under their button, wired by one function.
test('header menus open in the top layer, both through wireHeaderMenu', () => {
  const open = rules.find((rule) => /(^|\*\/)\s*\.v-board-menu:popover-open$/.test(rule.selector));
  assert.ok(open, 'popover rule');
  assert.match(open.body, /position:fixed/);
  assert.match(open.body, /margin:0/);
  const wire = viewer.slice(viewer.indexOf('  function wireHeaderMenu('), viewer.indexOf('  function renderWorkBoardSummary('));
  assert.match(wire, /menu\.setAttribute\('popover', 'manual'\)/);
  assert.match(wire, /menu\.showPopover\(\)/);
  assert.match(wire, /menu\.hidePopover\(\)/);
  assert.equal(viewer.match(/wireHeaderMenu\(summary, \$\('#vWork(Department|Board)Trigger'/g)?.length, 2);
});
