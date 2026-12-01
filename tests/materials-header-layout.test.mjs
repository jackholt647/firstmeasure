// GP-413: the Operations (materials) header on a phone reads: units toggle, New sublist, then Send and Download, both red,
// on the right; Download is a plain download icon; New sublist is one list icon with a plus at its foot; a column's menu
// is a vertical ⋮. Every button in the row is the same 36 px square on a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/apps/materials/project.js'), 'utf8');
const defaults = JSON.parse(fs.readFileSync(path.join(root, 'public/v1/tests/fixtures/slots/project.operations.header.end.json'), 'utf8'));
const buttonsWith = (marker) => source.split('<button').slice(1).map((part) => part.slice(0, part.indexOf('</button>'))).filter((tag) => tag.includes(marker));

test('Download is a plain download icon, red like Send', () => {
  const [download] = buttonsWith('data-mt-download data-mt-download-kinds');
  assert.match(download, /'fa-download'/);
  assert.doesNotMatch(download, /fa-file-arrow-down/);
  assert.match(source, /\.mt-workspace-actions button\.mt-download\{border-color:var\(--primary,#d93025\);background:var\(--primary,#d93025\)/);
});

test('New sublist is one icon (NEW_LIST_ICON), not a list and a plus side by side', () => {
  assert.match(source, /const NEW_LIST_ICON = 'fa-list mt-new-list-icon';/);
  const buttons = buttonsWith('data-mt-new-category-list="${escapeHtml(');
  assert.ok(buttons.length >= 2, 'the phone header button and the column tool');
  for (const button of buttons.filter((tag) => /New sublist/.test(tag))) {
    assert.equal((button.match(/<i /g) || []).length, 1, button);
    assert.match(button, /\$\{NEW_LIST_ICON\}/);
  }
  assert.match(source, /\.mt-new-list-icon::after\{content:'\\\\f067'/);
});

test('a column menu is a vertical ellipsis', () => {
  const menus = buttonsWith('data-mt-column-menu="');
  assert.ok(menus.length >= 2, 'the phone title and the desktop column heading');
  for (const menu of menus) assert.match(menu, /fa-ellipsis-vertical/);
});

test('the row reads units, New sublist, then Send and Download (template and slot defaults agree)', () => {
  const row = source.slice(source.indexOf('<div class="mt-workspace-actions">'));
  const at = (token) => row.indexOf(token);
  assert.ok(at('${units}${newList}') > 0 && at('${units}${newList}') < at('${send}${download}'), 'units, New sublist ... Send, Download');
  const priority = Object.fromEntries(defaults.items.map((item) => [item.id, item.priority]));
  assert.ok(priority.icon_toggles < priority.new_sublist && priority.new_sublist < 300, 'New sublist right after the units toggle (before work order items at 300+)');
  assert.ok(priority.reserve_equipment < priority.order_materials && priority.order_materials < priority.download && priority.download < priority.schedule_job);
});

test('Send, Download and New sublist are 36 px squares on a phone (border-box)', () => {
  assert.match(source, /\.mt-phone-lists \.mt-workspace-actions :is\(\.mt-download,\.mt-phone-new-list,\.mt-header-action\)\{box-sizing:border-box;width:36px;height:36px;/);
});
