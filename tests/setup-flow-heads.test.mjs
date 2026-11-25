// Checkouts and setup flows have one head (GP-223): the step as a pill top left and an X top right, like a
// guided setup's sheet. No flow head draws a title with an icon box over a 3px primary underline any more.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const OLD_UNDERLINE = /border-bottom:\s*3px solid var\(--primary/;

test('the setup wizard head is a step pill and an X', () => {
  const source = read('public/libraries/setup-wizard/setup-wizard.js');
  const head = /\.fm-wizard-head\{[^}]*\}/.exec(source)?.[0] || '';
  assert.ok(head, 'the wizard styles its head');
  assert.doesNotMatch(head, /border-bottom/, 'no underline under the head');
  assert.match(source, /<header class="fm-wizard-head">\s*<span class="fm-wizard-badge">/, 'the head starts with the step pill');
  assert.match(source, /class="fm-wizard-badge"><i [^>]*><\/i><span>\$\{String\(esc\(step\.label \|\| step\.id\)\)\}<\/span>/, 'the pill names the step on screen');
  assert.doesNotMatch(source, /fm-wizard-title-icon|fm-wizard-subtitle/, 'the old title icon and subtitle are gone');
});

test('platform billing sheets use the same head', () => {
  const source = read('public/libraries/apps/settings/platform-billing.js');
  assert.match(source, /<div class="pbs-head"><span class="pbs-badge">/);
  assert.doesNotMatch(source, /pbs-title|pbs-icon/);
});

test('no setup or checkout library draws the old underlined head', () => {
  for (const file of [
    'public/libraries/setup-wizard/setup-wizard.js',
    'public/libraries/apps/settings/platform-billing.js',
    'public/libraries/apps/settings/sms-registration.js',
    'public/libraries/apps/settings/domains.js',
    'public/libraries/app-setup-workflows/app-setup-workflows.js',
    'public/libraries/payment-intake/payment-intake.js',
  ]) assert.doesNotMatch(read(file), OLD_UNDERLINE, file);
});

test('the billing review step has no subtitle and a one-line due-today note (GP-227)', () => {
  const source = read('public/libraries/apps/settings/platform-billing.js');
  const review = /function quoteHtml[\s\S]*?<div class="pbx-summary">/.exec(source)?.[0] || '';
  assert.ok(review, 'the review step is drawn by quoteHtml');
  assert.match(review, /Review and pay[^<]*<\/h3><\/div>/, 'the heading stands alone');
  assert.doesNotMatch(source, /Check what changes, then confirm\./);
  const due = /<div class="pbx-due">[\s\S]*?<\/small>/.exec(source)?.[0] || '';
  assert.ok(due, 'the due-today block has a note');
  for (const note of due.match(/['`][A-Z][^'`]*['`]/g) || []) assert.ok(note.replace(/\$\{[^`]*?\)\}/g, '11/11/2026').length <= 60, `due-today note too long: ${note}`);
  assert.doesNotMatch(due, /existing paid subscription is credited|charged at checkout/);
});
