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

// GP-462: the header's buttons flickered as they came and went. The markup carried the animation (is-entering /
// is-leaving from state.headerActions), so every redraw changed the slot's parts and swapped its buttons mid-way, and
// keyframes on max-width made the slot fit (and rebuild its More menu) every frame. The same state now always draws the
// same row; syncResourceHeader animates a real change, with transform and opacity alone.
test('the header carries no animation state; its buttons move by transform and opacity only', () => {
  const render = source.slice(source.indexOf('function renderResourceHeader(){'), source.indexOf('function renderPhoneTitle('));
  assert.doesNotMatch(render, /is-entering|is-leaving|headerActions|setTimeout/);
  assert.doesNotMatch(source, /@keyframes mt-action-(in|out)/);
  const sync = source.slice(source.indexOf('function syncResourceHeader(){'), source.indexOf('function columnWeights(){'));
  assert.match(sync, /const before=headerActionBoxes\(header\)/);
  assert.match(sync, /animateHeaderActions\(header,before\)/);
  const keyframes = [...sync.matchAll(/\.animate\(\[([^\]]*)\]/g)].map((match) => match[1]);
  assert.ok(keyframes.length >= 3, 'came, moved and went');
  for (const frames of keyframes) assert.deepEqual([...frames.matchAll(/([a-z][\w-]*)\s*:/gi)].map((match) => match[1]).filter((key) => !['opacity', 'transform'].includes(key)), [], frames);
});
