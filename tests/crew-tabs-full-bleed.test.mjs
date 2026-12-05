// The crew Today and Receipts tabs have no outer margin (GP-569): they are full-bleed, so the portal's grey inset
// never frames them, and .crew-shell is the whole tab, its own scroller, with all the space around the content as
// its padding.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, 'public/libraries/apps', file), 'utf8');
const TABS = ['crew_overview', 'crew_receipts'];

test('Today and Receipts are declared full-bleed, before and after the crew bundle loads', () => {
  const manifest = read('firstmate-apps-manifest.js');
  const app = read('crew/app.js');
  for (const tab of TABS) {
    const entry = new RegExp(`\\{\\s*id: 'portal\\.${tab}',[\\s\\S]*?bundles:`).exec(manifest)?.[0];
    assert.ok(entry, `portal.${tab} manifest entry`);
    assert.match(entry, /fullBleed: true/, `portal.${tab} manifest entry is full-bleed`);
    const registration = new RegExp(`registerPortal\\(\\{ id:'portal\\.${tab}'[^\\n]*`).exec(app)?.[0] || '';
    assert.match(registration, /fullBleed:true/, `portal.${tab} registration is full-bleed`);
  }
});

test('the crew shell fills the tab, scrolls itself and has padding, never a margin', () => {
  const app = read('crew/app.js');
  const rules = [...app.matchAll(/\.crew-shell\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(rules.length >= 2, 'the shell rule and its phone rule');
  const [shell] = rules;
  assert.match(shell, /height:100%/);
  assert.match(shell, /overflow:auto/);
  assert.match(shell, /padding:/);
  for (const rule of rules) assert.doesNotMatch(rule, /margin/, 'all the space is the shell\'s padding');
});
