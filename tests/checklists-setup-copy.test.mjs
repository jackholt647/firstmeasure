// The Checklists setup's edit page stays short (GP-274): one fixed lead on every checklist, no "Press Dictate" hint,
// and how to dictate only once Dictate is pressed.
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../public/libraries/guided-experiences/checklists-setup.js', import.meta.url), 'utf8');

test('the edit page has one lead and no always-on dictation copy', () => {
  assert.doesNotMatch(source, /lead_first|lead_next|hint_next|gxk-hint/, 'no lead that changes between checklists, no hint line');
  assert.match(source, /<p class="gxk-lead">\$\{esc\(text\(ctx\.options\?\.lead, 'Set up your checklist'\)\)\}<\/p>/);
  const tip = source.slice(source.indexOf('const tipHtml = () => {'), source.indexOf('const itemsHtml'));
  assert.ok(tip.indexOf("if (!recording) return '';") > 0 && tip.indexOf("if (!recording) return '';") < tip.indexOf('gx_cl_setup_tip_1'), 'the steps show only while recording');
});

// GP-417: the pick step lets people choose tiles one by one; it adds no "Select all" to the footer.
test('the pick step has no Select all button', () => {
  assert.doesNotMatch(source, /gx_cl_setup_all|gxk-all|actions\.appendChild/);
});
