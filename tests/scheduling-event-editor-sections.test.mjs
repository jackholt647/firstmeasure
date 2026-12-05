// The scheduling event editor is one coherent form (GP-524): Assigned,
// Equipment and Share with customer are rows of one style with one kind of
// label, a missing crew is a red pill on the Assigned row (not a warning row
// of its own), "No equipment" sits on the Equipment row's head, and neither
// the equipment requirement note nor the share disclaimer is drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const scheduling = read('public/libraries/apps/scheduling/app.js');
const projectSchedule = read('public/libraries/apps/project-schedule/panel.js');

test('the section labels share one style, sentence case', () => {
  const rule = scheduling.match(/\.dash-event-assignees-label,\.dash-event-section-label\{([^}]*)\}/);
  assert.ok(rule, 'Assigned and the other section labels share one rule');
  assert.doesNotMatch(rule[1], /text-transform/);
  assert.match(scheduling, /<strong class="dash-event-section-label">\$\{\(globalThis\.PlatformLanguage\?\.htmlText\("scheduling","m_a043dc814fd7c4","Share with customer"\)/);
  assert.match(scheduling, /function eventEquipmentHeadHtml\(chips, detailsToggleHtml = ''\)\{\s*return `<div class="dash-event-equipment-head"><strong class="dash-event-section-label">/);
  assert.doesNotMatch(scheduling, /<div class="dash-event-equipment-head"><i /, 'no icon in the Equipment head');
});

test('a missing crew is a pill on the Assigned row, not its own alert row', () => {
  assert.match(scheduling, /const ASSIGNEE_PILL_WARNINGS = \['crew_unassigned', 'salesperson_unassigned', 'assignment_unassigned'\]/);
  assert.match(scheduling, /"m_c770b54361b506","Crew not assigned"/);
  assert.match(scheduling, /chips \|\| \(missing \? `<span class="dash-event-assignee-missing"/);
  // The alert leaves out the warning the Assigned row shows, but keeps one
  // that offers a setup.
  assert.match(scheduling, /requirementAlertHtml\(draft, \{ assigneeShown:!!assigneeSectionHtml \}\)/);
  assert.match(scheduling, /\.filter\(\(warning\) => !\(folded && warning\?\.code === folded\.code && !warning\.setup\)\)/);
});

test('no equipment note, no share disclaimer, no empty-equipment row', () => {
  assert.doesNotMatch(scheduling, /m_f22c771a404a1e/);
  assert.doesNotMatch(scheduling, /m_ab1e5a7c9771dd/);
  assert.doesNotMatch(scheduling, /<div class="dash-event-equipment-chips">\$\{String\(chips \|\|/);
  assert.doesNotMatch(projectSchedule, /m_e2fe6c0dc1bf57/);
});
