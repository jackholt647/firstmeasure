import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

// GP-476: placing from the project Schedule tab, titles without the
// project's name, the day-count pill and other projects shown faded.
const publicRoot = path.resolve(import.meta.dirname, '..', '..');
const readSource = async (relativePath) => (await readFile(path.join(publicRoot, relativePath), 'utf8')).replace(/\r\n/g, '\n');
const panel = await readSource('libraries/apps/project-schedule/panel.js');
const view = await readSource('libraries/platform-schedule-view/platform-schedule-view.js');

const fn = (source, name) => {
  const start = source.indexOf(`\n  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
};

test('a click places the chosen item, also one already on the calendar', () => {
  const allowCreate = panel.slice(panel.indexOf('allowCreate: materialScheduleModeActive\n        ?'), panel.indexOf('allowEdit: canEditSchedule(),\n      allowAssign'));
  assert.ok(allowCreate.length > 0);
  assert.doesNotMatch(allowCreate, /materialEventIsScheduled/, 'a placed item chosen in the strip still places on a click');
  // A click on the sample that follows the pointer places it too.
  assert.match(panel, /if \(draftIsMaterial\(draft\)\) \{\n\s+\/\/[^\n]*\n\s+if \(materialScheduleModeActive && materialScheduleDraft\?\.__hover\) \{ saveMaterialScheduleDraft\(materialScheduleDraft\); return; \}/);
});

test('titles drop only the trailing name of the project the page is', () => {
  const context = { clean:(value) => String(value ?? '').trim() };
  vm.runInNewContext(`${fn(view, 'titleWithoutProject')}; this.titleWithoutProject = titleWithoutProject;`, context);
  const t = context.titleWithoutProject;
  const names = ['Jesse Hughes'];
  assert.equal(t({ title:'Roof replacement — Hughes', __project_names:names }), 'Roof replacement');
  assert.equal(t({ title:'Gutter install - Jesse Hughes', __project_names:names }), 'Gutter install');
  assert.equal(t({ title:'Roof replacement — Foster', __project_names:names }), 'Roof replacement — Foster');
  assert.equal(t({ title:'Roof replacement — Hughes' }), 'Roof replacement — Hughes', 'without a declared project the title is as written');
  assert.equal(t({ title:'Tear-off', __project_names:names }), 'Tear-off');
});

test('chips carry a day-count pill that opens a menu where the item may be resized', () => {
  assert.match(view, /data-prs-days="\$\{dayCount\}"/);
  assert.match(view, /const daysPill = event\.target\.closest\('\[data-prs-days\]'\);\n\s+if \(daysPill\) \{\n\s+openDaysMenu\(/);
  assert.match(view, /function chipPressIgnoredForDrag\(chip, event\)\{\n\s+return !!event\.target\.closest\('\[data-prs-confirm\],\[data-prs-lock-toggle\],\[data-prs-days\]'\);/);
  // The strip's pill sits beside its chip (no button in a button).
  assert.match(panel, /<span class="r-schedule-waiting-entry">\$\{button\}\$\{daysPill\}<\/span>/);
  assert.match(panel, /openDayCountMenu\?\.\(pill, scheduleItemDayCount\(event_\), \(count\) => setScheduleItemDays\(id, count\)\)/);
});

test('a range drawn while placing keeps its length', () => {
  assert.match(view, /publishDraft\(\{ start, end, allDay, granularity: allDay \? 'date' : 'time' \}, \{ resetExisting: !canExtendDraft \}, \{ drawn: !clickedSingleSlot \}\)/);
  assert.match(panel, /if \(meta\?\.drawn && next\) delete next\.__schedule_natural_range;/);
});

test('other projects show faded and read only, and can be hidden', () => {
  assert.match(panel, /__background:true/);
  assert.match(panel, /canEditEvent: \(event\) => !event\?\.__background/);
  assert.match(panel, /data-schedule-show-others/);
  assert.match(view, /\.prs-work-chip\.is-background \{ opacity:/);
  // Global Scheduling fades what is already placed while choosing a day.
  assert.match(view, /\.prs-wrap\.placement-active \.prs-work-chip:not\(/);
});

// GP-490: choosing an item on the open Schedule tab never switches to that tab again (a whole-window redraw and
// a server re-read on a large project), the hover preview is the calendar's own (no panel redraw per day), a drag
// while placing replaces it, and the item is named without the project.
test('placing stays quick: no tab switch, no redraw per hovered day, the item named as in the strip', () => {
  const focus = fn(panel, 'focusMaterialDelivery');
  assert.match(focus, /if \(!scheduleIsWidget\(\) && !state\.active\) setActivePreviewTab\('schedule'\);/);
  const hover = fn(panel, 'bindPlacementHover');
  assert.match(hover, /if \(schedulePlacementHoverLive\(\)\) \{[\s\S]{0,120}previewScheduleWaitingDrop\(materialScheduleEventId, start\);\n\s+return;/);
  assert.match(panel, /placementDragPreview: materialScheduleModeActive && !!materialEvent,/);
  assert.match(panel, /title: isMaterialDeliveryEvent\(materialEvent\) \? materialDeliveryTitle\(materialEvent\) : \(scheduleTitleWithoutProject\(materialEvent\)/);
  assert.match(view, /const previewTitle = \(activeDrag = drag\) => \(activeDrag\?\.item\?\.title \? titleWithoutProject\(activeDrag\.item\)/);
});
