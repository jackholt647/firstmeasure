// The scheduling event editor is one coherent form (GP-524, GP-785): who, equipment and the customer are rows of one
// kind (an icon and what is set, no label), a missing crew is the Assign button itself in red (not a warning row of its
// own), and neither the equipment requirement note nor the share disclaimer is drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { schedulingSource as scheduling, schedulingFunction as fn } from '../public/v1/tests/helpers/scheduling-source.mjs';

const root = path.resolve(import.meta.dirname, '..');
const projectSchedule = fs.readFileSync(path.join(root, 'public/libraries/apps/project-schedule/panel.js'), 'utf8');

test('who, equipment and the customer are rows of one kind', () => {
  assert.match(fn('customerPartHtml'), /editorRowHtml\('fa-user-check'/);
  assert.match(fn('eventEquipmentSectionHtml'), /editorRowHtml\('fa-truck-pickup'/);
  assert.match(scheduling, /return editorRowHtml\('fa-user', `<div class="dash-ev-chips" data-event-assignee-chips>/);
  assert.match(fn('customerPartHtml'), /label:T\('m_a043dc814fd7c4', 'Share with customer'\)/);
});

test('a missing crew is on the Assign button, not its own alert row', () => {
  assert.match(scheduling, /const ASSIGNEE_PILL_WARNINGS = \['crew_unassigned', 'salesperson_unassigned', 'assignment_unassigned'\]/);
  assert.match(scheduling, /"m_c770b54361b506","Crew not assigned"/);
  assert.match(scheduling, /const missing = chips \? null : assigneePillWarning\(draft\);/);
  assert.match(scheduling, /class="dash-ev-add \$\{missing \? 'is-missing' : ''\}"/);
  // The alert leaves out the warning the Assign button shows, but keeps one that offers a setup.
  assert.match(scheduling, /requirementAlertHtml\(draft, \{ assigneeShown:/);
  assert.match(scheduling, /\.filter\(\(warning\) => !\(folded && warning\?\.code === folded\.code && !warning\.setup\)\)/);
});

test('no equipment note, no share disclaimer, no empty-equipment row', () => {
  assert.doesNotMatch(scheduling, /m_f22c771a404a1e/);
  assert.doesNotMatch(scheduling, /m_ab1e5a7c9771dd/);
  assert.doesNotMatch(projectSchedule, /m_e2fe6c0dc1bf57/);
});
