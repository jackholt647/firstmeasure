// The Feedback portal tab fills the app area like every other app (GP-71): it is full-bleed, so the portal's grey
// shell inset never frames it or its welcome, and its host is its own scroller. Since 2026-12-07 (Jack) the page is
// the portal's grey with cards on it, as My Contacts, and the shared header's padding is the only gap above it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, 'public/libraries/apps', file), 'utf8');

test('portal.feedback is declared full-bleed, before and after its bundle loads', () => {
  const manifest = read('firstmate-apps-manifest.js');
  const entry = /\{\s*id: 'portal\.feedback',[\s\S]*?bundles:/.exec(manifest)?.[0];
  assert.ok(entry, 'portal.feedback manifest entry');
  assert.match(entry, /fullBleed: true/);
  assert.match(manifest, /'portal\.feedback': \{[^}]*fullBleed:true[^}]*\}/);
});

test('the Feedback host is a grey scroller with no outer margin and no second top gap', () => {
  const css = /style\.textContent = '([^']+)'/.exec(read('feedback/app.js'))?.[1] || '';
  const host = /\.fm-feedback-host\{([^}]*)\}/.exec(css)?.[1] || '';
  assert.match(host, /height:100%/);
  assert.match(host, /overflow:auto/);
  assert.match(host, /background:var\(--fm-bg,#f0f2f5\)/, 'the page grey, as the shared header');
  assert.match(host, /padding:0 22px 22px/, 'the header gives the top gap; the host only its side inset');
  assert.doesNotMatch(host, /margin|max-width/, 'the host fills the tab; only its content is capped');
});
