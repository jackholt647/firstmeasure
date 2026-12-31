// Send and Present inside the agentic proposal workflow's pane (GP-613, Jack): the Send dialog drawn in a host
// (openSendModal's `host`) is one column from the top of the pane, Email and Preview as tabs, the pane the only scroll
// and Send kept in view; the full-screen dialog keeps its two columns. Present offers its two ways as cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const project = fs.readFileSync(path.join(root, 'public/libraries/apps/documents/project.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/libraries/apps/documents/documents.css'), 'utf8');
const between = (from, to) => project.slice(project.indexOf(from), project.indexOf(to, project.indexOf(from)));
const rule = (selector) => {
  const at = css.indexOf(`${selector}{`);
  assert.ok(at >= 0, `missing rule ${selector}`);
  return css.slice(at + selector.length + 1, css.indexOf('}', at));
};

test('the hosted Send has no fixed height, no modal padding and one column', () => {
  const modal = rule('.fmdx-inline-wrap>.fmdx-modal.fmdx-send-modal');
  assert.match(modal, /height:auto/);
  assert.match(modal, /padding:0/);
  assert.match(modal, /overflow:visible/);
  assert.match(modal, /flex-direction:column/);
  assert.match(rule('.fmdx-inline-wrap>.fmdx-send-modal>h2'), /padding:0/);
  assert.match(rule('.fmdx-inline-wrap .fmdx-send'), /display:flex;flex-direction:column/);
  assert.match(rule('.fmdx-inline-wrap .fmdx-send-tabs'), /display:flex/);
  assert.match(css, /\.fmdx-inline-wrap \.fmdx-send:not\(\[data-tab=preview\]\)>\.fmdx-send-preview,\.fmdx-inline-wrap \.fmdx-send\[data-tab=preview\]>\.fmdx-send-form\{display:none\}/);
  assert.match(rule('.fmdx-inline-wrap>.fmdx-send-modal .fmdx-send>[data-send-pane]'), /overflow:visible/);
  assert.match(rule('.fmdx-inline-wrap>.fmdx-send-modal>.fmdx-modal-foot'), /position:sticky;bottom:0/);
});

test('the full-screen Send dialog keeps its form and preview side by side', () => {
  assert.match(rule('.fmdx-send'), /grid-template-columns:minmax\(330px,410px\) minmax\(0,1fr\)/);
  assert.match(rule('.fmdx-send-tabs'), /display:none/);
});

test('the proposal builder hosts the Send dialog in its pane', () => {
  const send = between('const sendWidget = {', 'const presentWidget = {');
  assert.match(send, /openSendModal\(doc, \{ host: el\.querySelector\('\[data-pb-send\]'\)/);
});

test('Present offers presenting now, getting ready for offline, and sending', () => {
  const present = between('const presentWidget = {', '// A proposal by line items');
  assert.match(present, /data-pb-launch/);
  assert.match(present, /data-pb-share/);
  assert.match(present, /data-pb-offline/);
  // One Send sheet, the one the presenter has on a slide: no second dialog and no browser confirm.
  const share = between('async function sendPresentation(){', '// ---------------------------------------------------------------- ready for offline');
  assert.match(share, /tools\.sendSheet\(host/);
  assert.doesNotMatch(share, /window\.confirm\(/);
  assert.match(css + project, /\.fmdx-pb-present\{max-width:560px;margin:0 auto;/);
});
