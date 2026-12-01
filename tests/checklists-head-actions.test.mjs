// FM-447: the project Checklists tab header keeps "New checklist" as a plus
// icon beside the "New from Audio" mic, never a full-width button on phones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

test('New checklist is an icon button just left of the mic', () => {
  const actions = [...source.matchAll(/<div class="fmcl-head-actions">([\s\S]*?)<\/div><\/header>/g)].find((match) => match[1].includes('data-fmcl-new-toggle'));
  assert.ok(actions, 'header actions markup found');
  const html = actions[1];
  const toggle = html.match(/<button class="fmcl-btn primary new-checklist"[^>]*data-fmcl-new-toggle[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(toggle, 'New checklist button carries the new-checklist class');
  assert.match(toggle[0], /aria-label="/, 'icon button keeps its label for screen readers');
  assert.match(toggle[0], /title="/, 'icon button keeps its label as a tooltip');
  assert.equal(toggle[1].trim(), '<i class="fas fa-plus" aria-hidden="true"></i>', 'button shows only the plus icon');
  assert.ok(html.indexOf('data-fmcl-new-toggle') < html.indexOf('data-fmcl-new-audio'), 'plus sits left of the mic');
});

test('header buttons are sized like the mic and never stretched', () => {
  assert.match(source, /\.fmcl-btn\.new-checklist\{width:38px;padding:0\}/);
  assert.doesNotMatch(source, /\.fmcl-head-actions \.fmcl-btn\.primary\{flex:1\}/);
  assert.doesNotMatch(source, /\.fmcl-head-actions\{width:100%\}/);
});

// GP-276: on a phone each checklist's head is dictate, More (document, send to crew, delete) and the options button
// (who completes, customer access), with "x of y done" under the title; the desktop never shows these.
test('phone checklist head: dictate, More and options, hidden on the desktop', () => {
  const tools = source.match(/const phoneToolsHtml = [\s\S]*?\n    };/);
  assert.ok(tools, 'phone tools markup found');
  for (const run of ['document', 'send-crew', 'cl-delete']) {
    assert.match(tools[0], new RegExp(`data-fmcl-more-run="${run}"`), `More menu runs ${run}`);
    assert.match(source, new RegExp(`data-fmcl-${run}[ >]`), `the ${run} button it presses is still drawn`);
  }
  assert.match(tools[0], /data-fmcl-options/);
  assert.doesNotMatch(tools[0], /[>"]\(globalThis\.PlatformLanguage/, 'copy is interpolated, not printed as code');
  assert.match(source, /data-fmcl-voice-update/, 'the setup tip still finds the dictate button');
  assert.match(source, /\.fmcl-phone-tool,\.fmcl-cl-copy \.fmcl-progress\{display:none\}/, 'desktop hides the phone tools and progress line');
  const phone = source.match(/\/\* Phone \(GP-276\)[\s\S]*?\n    \}\n/);
  assert.ok(phone && /@media\(max-width:760px\)\{/.test(source.slice(source.indexOf('/* Phone (GP-276)'))), 'phone rules sit in the phone media query');
  assert.match(phone[0], /\.fmcl-card:not\(\.options-open\) \.fmcl-card-actions \.fmcl-menu-wrap\{display:none\}/);
  assert.match(phone[0], /\.fmcl-add input\{width:0;/, 'the add row never widens the card');
});

// GP-431: a shopping list on a phone is full-width rows split by thin lines, the amount as one plain line under the
// name, a small picture only when the list has pictures, and the row buttons side by side.
test('phone shopping rows: dividers, one-line amount, no empty thumbnails', () => {
  const phone = source.match(/\/\* Shopping lists \(GP-431\)[\s\S]*?\n    \}\n/);
  assert.ok(phone, 'GP-431 phone shopping rules found');
  const css = phone[0];
  assert.match(css, /\.fmcl-shop-item\{border:0;border-bottom:1px solid #eaecf0;border-radius:0/, 'rows have a divider, not a card');
  assert.match(css, /\.fmcl-items:has\(>\.fmcl-shop-item\)\{gap:0/, 'rows touch, the divider separates them');
  assert.match(css, /small\.fmcl-shop-details\{display:none\}/, 'material details stay off the phone');
  assert.match(css, /\.fmcl-shop-item \.fmcl-shop-qty\{[^}]*padding:0[^}]*\}/, 'amount is plain text, not a pill');
  assert.doesNotMatch(css, /\.fmcl-shop-qty\{[^}]*(background|border-radius)/, 'amount is plain text, not a pill');
  assert.match(css, /grid-template-columns:auto auto minmax\(0,1fr\) auto auto;[^}]*column-gap:0/, 'buttons sit side by side');
  assert.match(source, /if \(!arr\(checklist\?\.items\)\.some\(shoppingImage\)\) return '';/, 'no thumbnail when the list has no pictures');
});
