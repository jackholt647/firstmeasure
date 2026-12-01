// GP-421: the six-dot grip on each Operations (Materials) line is a pointer-driven drag handle. HTML5 drag and drop
// never fires on touch (the Android app), so the grip must not go back to draggable="true": a mouse lifts the line
// after a few pixels, a finger after a short hold, a tap still opens the list menu, and the drop goes through dropItem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const project = readFileSync(new URL('../public/libraries/apps/materials/project.js', import.meta.url), 'utf8');
const between = (from, to) => project.slice(project.indexOf(from), project.indexOf(to, project.indexOf(from)));

test('the grip uses pointer events, not HTML5 drag and drop', () => {
  assert.doesNotMatch(project, /draggable="true"/, 'no HTML5 draggable rows or grips');
  assert.doesNotMatch(project, /addEventListener\('(dragstart|dragover|drop)'/, 'no HTML5 drag listeners');
  assert.match(project, /<span class="mt-drag" role="button" tabindex="0" data-mt-list-trigger=/);
  assert.match(project, /button\.addEventListener\('pointerdown', \(event\) => startLineDrag\(event, button\)\)/);
  assert.match(project, /\.mt-drag\{[^}]*touch-action:none[^}]*-webkit-touch-callout:none/, 'the grip never scrolls or long-press menus');
});

test('touch lifts after a hold, a mouse after a small move, and a tap still opens the list menu', () => {
  const start = between('function startLineDrag(', 'function liftLine(');
  assert.match(start, /if \(touch\) lineDrag\.hold = setTimeout\(/);
  assert.match(start, /state\.saving\) return;/, 'no drag while a save is running');
  const move = between('function moveLineDrag(', 'function markLineDrop(');
  assert.match(move, /drag\.touch \? 8 : 4/);
  assert.match(project, /if \(event\.type === 'click' && performance\.now\(\) < lineDragClickSuppressUntil\) return;/, 'a drop does not also open the menu');
  // The phone carousel leaves the grip alone so a drag never rolls to the neighbouring list.
  assert.match(project, /event\.target\.closest\('\.mt-drag,\[data-mt-no-swipe\]'\)/);
});

test('the lifted line floats in the top layer, marks its place and drops through dropItem', () => {
  const lift = between('function liftLine(', 'function placeLineGhost(');
  assert.match(lift, /ghost\.popover = 'manual'/, 'above the project window stacking');
  const mark = between('function markLineDrop(', 'function autoScrollLine(');
  assert.match(mark, /dragAccepts\(pane\.dataset\.mtPaneList\)/, 'only lists of the same kind take it');
  assert.match(mark, /'drop-after' : 'drop-before'/);
  const end = between('function endLineDrag(', 'function stopLineDrag(');
  assert.match(end, /dropItem\(drag\.itemId, drag\.listId, target\.listId, target\.anchor, target\.after\)/);
  assert.match(end, /event\.type === 'pointerup' \? drag\.target : null/, 'a cancelled pointer puts it back');
  assert.match(project, /function keyLineDrag\(event\)\{\s*if \(event\.key !== 'Escape'/);
});
