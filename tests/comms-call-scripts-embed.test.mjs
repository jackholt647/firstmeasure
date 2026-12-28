// Communications › Call scripts is Templates' workflows list and editor (documents/studio.js, embed collection
// call_script). GP-708: it must look as it does in Templates. Communications' own button, field and table looks stop at
// its host, an open script takes the whole space (the header too), and the script workspace has one header row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, 'public/libraries/apps', file), 'utf8');
const css = read('comms/communications.css');

test("Communications' tag rules do not reach the embedded call scripts", () => {
  const leaks = [];
  for (const match of css.matchAll(/(?<![\w-])\.fmcm (button|input|select|textarea|table|th|td|tbody|:focus-visible)(?![\w-])([^{]*)/g)) {
    if (!match[2].startsWith(':where(:not(.fmcv-scripts *,.fmcv *))')) leaks.push(match[0]);
  }
  assert.deepEqual(leaks, [], 'scope each with :where(:not(.fmcv-scripts *,.fmcv *)) so it keeps its specificity');
  assert.match(read('comms/call-views.css'), /\.fmcv-scripts\{font-size:16px;line-height:normal;/);
});

test('an open call script has the whole space, the header included', () => {
  assert.match(css, /\.fmcm\.is-script-open>:is\(\[data-app-header\],app-tab-strip\)\{display:none!important\}/);
  const workspace = read('comms/workspace.js');
  assert.match(workspace, /embed:\{collection:'call_script',onEditing:value=>options\.onEditing\?\.\(!!value\)/);
  const studio = read('documents/studio.js');
  assert.match(studio, /if \(scriptsOnly\) embed\.onEditing\?\.\(true\)/);
  assert.match(studio, /if \(scriptsOnly\) embed\.onEditing\?\.\(false\)/);
});

test('the script workspace is one header row: the open layout with the name and buttons in its bar', () => {
  const studio = read('documents/studio.js');
  const open = studio.slice(studio.indexOf('async function openScriptWorkspace'), studio.indexOf('function destroyWorkflowAgent'));
  assert.match(open, /card: true, canvas: true/);
  assert.match(open, /bar: \{ before: token\.bar\.name, after: token\.bar\.end \}/);
  const screen = studio.slice(studio.indexOf('function renderWorkflowEditor'), studio.indexOf('// ----------------------------------------------------------- new theme'));
  assert.match(screen, /\$\{inWorkspace \? '' : `<header class="fmdx-editor-top">/);
});
