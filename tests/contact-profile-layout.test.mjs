// The contact window's profile photo is a centred round avatar with Remove as a badge on it, and on a phone the
// full-screen window covers the backdrop sliver the window manager's whole-pixel width leaves at the right edge (GP-285).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/apps/contacts/modal.js', import.meta.url), 'utf8');

test('the profile photo and its Remove badge share one centred wrap', () => {
  const render = source.slice(source.indexOf('function renderProfile()'), source.indexOf('function markWaiting('));
  assert.match(render, /mount\.innerHTML=`<div class="fm-contact-photo-wrap">/);
  assert.match(render, /id="fmContactPhotoRemove"[^`]*<\/div>`;/, 'Remove sits inside the wrap, not beside the photo');
  assert.match(source, /\.fm-contact-profile\{[^}]*justify-content:center/);
  assert.match(source, /\.fm-contact-photo-remove\{position:absolute/);
});

test('a phone contact window covers the backdrop at its edges', () => {
  assert.match(source, /\.fm-contact-win\[data-window-mobile="true"\]:not\(\[data-window="minimized"\]\)\{box-shadow:0 0 0 2px #fff\}/);
});
