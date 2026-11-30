// The Generate Proposal flow's measurements widget (documents/project.js proposalWidgets): measurements the project already
// has show read-only, and a tap expands them into the form; the form shows by itself only when there are none (Jack,
// GP-391: the opening's "I pulled in the measurements" card turned into the full input form a moment later on a phone).
// On a phone the form has no empty note line above its first group and no margin under its last.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const project = fs.readFileSync(path.join(root, 'public/libraries/apps/documents/project.js'), 'utf8');
const widget = project.slice(project.indexOf('const measurementsWidget = {'), project.indexOf('const previewWidget = {'));

test('the widget opens read-only when the draft has measurements, the form only when it has none', () => {
  assert.ok(widget.length > 0, 'measurementsWidget not found');
  assert.match(widget, /let editing = !\(Number\(proposalMeasurements\(doc\)\.roofSquares\) > 0\);/);
  assert.match(widget, /if \(!editing && measured\) \{[\s\S]*data-pb-expand[\s\S]*return;\s*\}/);
});

test('a tap on the read-only measurements expands them into the form', () => {
  assert.match(widget, /closest\('\[data-pb-expand\]'\)[\s\S]*editing = true; draw\(\);/);
});

test('the form has no empty note above it when measured, and no room under its last group on a phone', () => {
  assert.match(widget, /\$\{measured \? '' : `<p class="fmdx-pb-note">/);
  assert.match(project, /\.fmdx-pb-saved\{position:absolute;/);
  assert.match(project, /\.fmaf-live \.fmdx-pb-cat:last-child\{margin-bottom:0\}/);
});
