// The contact window's profile photo is a round avatar with Remove as a badge on it, at the left of the first row with
// first and last name beside it (GP-552), and on a phone the full-screen window covers the backdrop sliver the window manager's whole-pixel width leaves at the right edge (GP-285).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/apps/contacts/modal.js', import.meta.url), 'utf8');

test('the profile photo and its Remove badge share one wrap, beside the name fields', () => {
  const render = source.slice(source.indexOf('function renderProfile()'), source.indexOf('function markWaiting('));
  assert.match(render, /mount\.innerHTML=`<div class="fm-contact-photo-wrap">/);
  assert.match(render, /id="fmContactPhotoRemove"[^`]*<\/div>`;/, 'Remove sits inside the wrap, not beside the photo');
  assert.match(source, /<div class="fm-contact-head"><div class="fm-contact-profile" id="fmContactProfile"><\/div>\s*<div class="fm-contact-name-fields">/);
  assert.match(source, /\.fm-contact-head\{display:flex;align-items:center/);
  assert.match(source, /\.fm-contact-head>\.fm-contact-name-fields\{[^}]*grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(source, /\.fm-contact-photo-remove\{position:absolute/);
});

test('a phone contact window covers the backdrop at its edges', () => {
  assert.match(source, /\.fm-contact-win\[data-window-mobile="true"\]:not\(\[data-window="minimized"\]\)\{box-shadow:0 0 0 2px #fff\}/);
});

// GP-509: Projects and Photos & media sit on the same light gray as Docs (.fm-docs-wrap) and the project window.
test('every contact tab sits on the docs gray', () => {
  const docs = readFileSync(new URL('../public/libraries/apps/docs/project.js', import.meta.url), 'utf8');
  const gray = docs.match(/\.fm-docs-wrap\{[^}]*background:(#[0-9a-f]+)/)[1];
  assert.match(source, new RegExp(`\\.fm-contact-right\\{[^}]*background:${gray}`));
  assert.doesNotMatch(source, /#eef2f6/);
});

// GP-544: opening a contact or project that is already open but minimized brings its window back, never leaves it in
// the minimized bar (View contact from a project closed the project and showed nothing).
test('opening a contact or project restores its minimized window', () => {
  const open = source.slice(source.indexOf('async function open(contact'), source.indexOf('async function close('));
  assert.match(open, /contactWindow\?\.setVisible\(true\);\s*\/\/[^\n]*\n\s*if \(contactWindow\?\.state\?\.mode === 'minimized'\) \{ contactWindow\.restore\?\.\(\);/);
  const windows = readFileSync(new URL('../public/libraries/window-manager/project-windows.js', import.meta.url), 'utf8');
  // From a route only when the route has just come to name it or the navigation named it (GP-592,
  // public/v1/tests/project-window-minimized-route-browser.test.mjs).
  assert.match(windows, /const minimized = existing\.controller\?\.state\?\.mode === 'minimized';/);
  assert.match(windows, /const shouldFocus = [^;]*\(minimized && \(arrived \|\| routeNamed\)\);/);
  assert.match(windows, /if \(shouldFocus\) \{ existing\.controller\?\.restore\(\);/);
});

// GP-556: the profile photo editor is a cropper: the picture pans and zooms (slider, wheel, pinch) under a fixed round frame
// with the outside dimmed, a new upload opens it first, Escape is caught before the modal stack closes the contact window,
// and Apply uploads the framed square through the ordinary profile upload.
test('the profile photo opens in a pan and zoom cropper before it uploads', () => {
  const cropper = source.slice(source.indexOf('async function openPhotoCropper('), source.indexOf('function orgLabel()'));
  assert.match(cropper, /addEventListener\('pointermove'/);
  assert.match(cropper, /addEventListener\('wheel',[^\n]*\{passive:false\}\)/);
  assert.match(cropper, /pointers\.size>1/, 'two pointers pinch');
  assert.match(cropper, /ctx\.fill\('evenodd'\)/, 'the area outside the frame is dimmed');
  assert.match(cropper, /window\.addEventListener\('keydown',onKey,true\)/);
  assert.match(cropper, /event\.key!=='Escape'[^\n]*stopImmediatePropagation/);
  assert.match(cropper, /uploadContactFiles\(\[new File\(\[photo\],'profile-photo\.jpg'[^\n]*\],true\)/);
  assert.match(source, /\.fm-contact-crop-stage canvas\{[^}]*touch-action:none/);
  const render = source.slice(source.indexOf('function renderProfile()'), source.indexOf('function markWaiting('));
  assert.match(render, /#fmContactPhotoUpload'\)\?\.addEventListener\('change',[^\n]*openPhotoCropper\(file/);
  assert.doesNotMatch(render, /uploadContactFiles\(event\.target\.files,true\)/);
});
