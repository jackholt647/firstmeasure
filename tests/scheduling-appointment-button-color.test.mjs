// The Scheduling "New event" button (desktop and phone) is drawn in the organization's primary color, never a hard-coded
// red (GP-83). It is the shared schedule header's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/platform-schedule-view/schedule-header.js', import.meta.url), 'utf8');

test('the new event button uses the primary color', () => {
  const rule = source.match(/\.psh-new\{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /background:var\(--psh-brand\)/);
  assert.match(rule, /color:var\(--on-primary,#fff\)/);
  assert.match(source, /--psh-brand:var\(--primary,/);
});

test('no new event button rule hard-codes a red', () => {
  for (const [, body] of source.matchAll(/\.psh-(?:new|phone-new)[^{}]*\{([^}]*)\}/g)) assert.doesNotMatch(body.replace(/var\([^()]*\)/g, ''), /#(d93025|b42318)\b/i, body);
});
