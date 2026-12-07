// The agentic document viewer's layout (documents/project.js, GP-605): the document screen's top bar stays across the
// whole width, the workspace (conversation + preview) sits in the screen under it and only the screen's body moves into
// the preview widget. A locked document's workspace is on the viewer's grey, with the conversation recoloured for it
// (Jack: the conversation in a white column that pushed the header aside looked bad).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const project = fs.readFileSync(path.join(root, 'public/libraries/apps/documents/project.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/libraries/apps/documents/documents.css'), 'utf8');
const between = (from, to) => project.slice(project.indexOf(from), project.indexOf(to, project.indexOf(from)));

test('the workspace goes under the top bar and only the screen body moves into the preview', () => {
  const place = between('function placeAgenticViewer(viewer){', 'function closeAgenticViewer(');
  assert.match(place, /querySelector\('\[data-fmdx-editor-screen\] > \[data-fmdx-editor-body\]'\)/);
  assert.match(place, /body\.before\(viewer\.host\);/);
  assert.match(place, /viewer\.pane\.replaceChildren\(body\)/);
  const attach = between('function attachAgenticViewer(){', 'function placeAgenticViewer(');
  assert.doesNotMatch(attach, /el\.append\(shell\)/, 'the whole screen (with its top bar) must not move into the widget');
  assert.match(attach, /placeAgenticViewer\(viewer\)/);
});

test('drawing the screen again keeps the workspace and puts it back under the new top bar', () => {
  const render = between('function renderDocScreen(){', "root.querySelector('[data-fmdx-back]')");
  assert.match(render, /viewer\?\.host\.remove\(\);\s*root\.innerHTML = `/);
  assert.match(render, /if \(viewer\) placeAgenticViewer\(viewer\);/);
});

test('the workspace takes the document background, the viewer grey for a locked document', () => {
  assert.match(css, /\.fmdx-editor-screen>\.fmdx-pb-host\.fmdx-agentic-viewer\{flex:1;height:auto;min-height:0;background:transparent\}/);
  assert.match(css, /\.fmdx-viewer-scroll\{[^}]*background:var\(--fmdx-stage,#525a66\)/);
  assert.match(css, /\.fmdx-editor-screen\[data-readonly=true\]>\.fmdx-agentic-viewer\{background:var\(--fmdx-stage,#525a66\)/);
  assert.match(css, /\.fmdx-editor-screen\[data-readonly=true\]>\.fmdx-agentic-viewer \.fmaf-ws \.fma-msg\.assistant\{/);
  assert.match(css, /\.fmdx-agentic-viewer \.fmaf-ws \.fma-ws-agent\{background:transparent\}/);
});

// GP-611 (Jack): the project window's Agent button turns the conversation off and on, so the document's top bar has
// no Agent button of its own; a locked document opens at fit width; the page's shadow stays inside the fit-width margin
// (a wide one was clipped at the stage's edges and read as a second grey); an editable document's canvas takes the
// conversation's grey.
test('the viewer has no Agent button of its own in the top bar', () => {
  assert.doesNotMatch(project, /data-fmdx-viewer-agent/);
  const render = between('function renderDocScreen(){', "root.querySelector('[data-fmdx-back]')");
  assert.match(render, /const docAgent = !readOnly && !state\.viewerWanted && /);
  assert.match(render, /\$\{String\(docAgent \? `<button[^`]*data-fmdx-agent-btn/);
  const attach = between('function attachAgenticViewer(){', 'function placeAgenticViewer(');
  assert.match(attach, /PlatformAssistant\?\.dock\?\.host\?\.\(host, \{[^}]*toggle: \(\) => setViewerChat\(/);
});

test('a locked document opens at fit width and the page shadow fits its margin', () => {
  const readOnly = between('function mountReadOnlyCanvas(canvas){', 'async function currentSnapshot(');
  assert.match(readOnly, /mountDocViewer\(canvas, \{ doc, initialZoom: 'width'/);
  assert.match(css, /\.fmdx-viewer-stage \.fmdoc-page\{box-shadow:0 1px 3px rgba\(0,0,0,\.26\),0 6px 18px rgba\(0,0,0,\.2\);/);
  assert.match(css, /\.fmdx-viewer-pane \.fmde-canvas\{background:var\(--fmdx-bg,#f8fafc\)\}/);
});
