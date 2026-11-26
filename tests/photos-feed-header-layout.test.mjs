// GP-288: on a phone the Feed's "Write a post" field sits in the toolbar, left of
// the view and shown buttons (not as its own row in the list), and the composer
// grows down from it. The shown/hidden menu says what it is, not "Filters".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const feed = readFileSync(new URL('../public/libraries/apps/photos/feed.js', import.meta.url), 'utf8');
const toolbar = feed.slice(feed.indexOf('<div class="pf-toolbar" data-app-header>'), feed.indexOf('<div data-photo-feed-dynamic>'));

test('the Write a post field is in the toolbar, before the view and shown buttons', () => {
  const post = toolbar.indexOf('${feedMobilePostHtml()}');
  assert.ok(post > 0, 'feedMobilePostHtml() is drawn in the toolbar');
  assert.ok(post < toolbar.indexOf('<div class="pf-density">'));
  assert.ok(post < toolbar.indexOf('<div class="pf-shown-wrap">'));
  assert.equal(feed.split('${feedMobilePostHtml()}').length, 2, 'drawn once, not also above the list');
});

test('the phone field is a thin 40px field that fills the toolbar', () => {
  const rule = feed.split('\n').find(line => line.trim().startsWith('.pf-wrap[data-pf-page="feed"] .pf-mobile-post{')) || '';
  assert.match(rule, /height:40px/);
  assert.match(rule, /flex:1 1 auto/);
});

test('the phone composer opens where the field is and grows downward', () => {
  assert.match(feed, /--pf-compose-top:\$\{state\.composerTop\}px/);
  assert.match(feed, /\.pf-overlay\.pf-compose-enter>\.pf-dialog\[data-feed-compose\]\{animation:pfFeedComposeDown/);
});

test('the shown menu is not titled Filters', () => {
  assert.doesNotMatch(feed, /<strong>Filters<\/strong>/);
  assert.match(feed, /feedText\('feed_shown_title','Shown in the feed'\)/);
});
