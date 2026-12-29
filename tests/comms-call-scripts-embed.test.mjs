// Communications › Call scripts is Templates' workflows list and editor (documents/studio.js, embed collection
// call_script). GP-708: it must look as it does in Templates. Communications has no tag rules that reach
// it, an open script tells its host (the settings window) so it can take the whole space, and the script workspace has one header row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, 'public/libraries/apps', file), 'utf8');
const css = read('comms/communications.css');

test("Communications has no tag rules of its own that could reach the embedded call scripts", () => {
  assert.deepEqual([...css.matchAll(/(?<![\w-])\.fmcm(?![\w-])[^{]*/g)].map((match) => match[0]), [], 'the .fmcm shell is gone');
  assert.match(read('comms/call-views.css'), /\.fmcv-scripts\{font-size:16px;line-height:normal;/);
});

test('an open call script tells its host, which gives it the whole space', () => {
  const workspace = read('comms/workspace.js');
  assert.match(workspace, /embed:\{collection:'call_script',onEditing:value=>options\.onEditing\?\.\(!!value\)/);
  const studio = read('documents/studio.js');
  assert.match(studio, /if \(scriptsOnly\) embed\.onEditing\?\.\(true\)/);
  assert.match(studio, /if \(scriptsOnly\) embed\.onEditing\?\.\(false\)/);
});

test('the script workspace is one header row: the open layout with the name and buttons in its bar', () => {
  const studio = read('documents/studio.js');
  const open = studio.slice(studio.indexOf('async function openScriptWorkspace'));
  assert.match(open, /EF\.workspace\(root\.querySelector\('\[data-script-workspace\]'\)/);
  // The one workflow editor draws that row itself, from the script's own source (GP-746).
  assert.match(studio, /window\.FMWorkflowEditor\.mount\(canvas, \{[\s\S]{0,900}head: \{\s+source: workflowSource\(\)/);
});
