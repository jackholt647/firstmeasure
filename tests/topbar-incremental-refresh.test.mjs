// GP-402 (GP-398): the top bar's 10 s poll and realtime events patch the notifications and messages menus by row id,
// and the notifications and attention feeds tell their listeners only about a real change
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const topbar = read('portal/scripts/topbar.js');
const notifications = read('libraries/platform-notifications/platform-notifications.js');
const banners = read('libraries/platform-banners/platform-banners.js');
const body = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return source.slice(start, source.indexOf('\n  }\n', start));
};

test('the notifications and messages lists are patched by row id, never replaced', () => {
  const renderNotifications = body(topbar, 'renderNotifications');
  assert.doesNotMatch(renderNotifications, /\b(list|mobileList)\.innerHTML\s*=/, 'no list innerHTML');
  assert.match(renderNotifications, /patchList\(list, notificationListHtml\(/);
  assert.match(renderNotifications, /patchList\(mobileList, notificationListHtml\(/);
  const renderMessages = body(topbar, 'renderMessagesList');
  assert.doesNotMatch(renderMessages, /innerHTML\s*=/, 'no list innerHTML');
  assert.match(renderMessages, /patchList\(list, html, bindMessageRows\)/);
});

test('an unchanged list is not touched, and only added nodes are bound', () => {
  const patchList = body(topbar, 'patchList');
  assert.match(patchList, /if \(appliedListHtml\.get\(list\) === html\) return;/);
  assert.match(patchList, /patch\(list, html, \{ key:listRowKey, added:/);
  assert.match(patchList, /bind\(bindingRoot\(node\)\)/);
});

test('rows are keyed by record id, not by their position', () => {
  assert.match(topbar, /data-message-entry="\$\{escapeHtml\(messageEntryKey\(entry, index\)\)\}"/);
  assert.doesNotMatch(topbar, /data-message-entry="\$\{index\}"/);
  assert.doesNotMatch(body(topbar, 'bindMessageRows'), /entries\[Number\(/, 'a row opens its entry by id');
  assert.match(body(topbar, 'bindNotificationList'), /renderedNotifications\.find\(/, 'a row opens its notification by id');
});

test('the feeds notify listeners only when what they draw changed', () => {
  const notify = body(notifications, 'notify');
  assert.match(notify, /if \(key === notifiedKey\) return;/);
  assert.match(body(notifications, 'stateKey'), /!!state\.loaded_at/, 'the read time is not a change');
  const bannersNotify = body(banners, 'notify');
  assert.match(bannersNotify, /if \(signature === notifiedSignature\) return;/);
  const signature = body(banners, 'stateSignature');
  assert.doesNotMatch(signature, /updated_at|created_at|loadedAt/, 'read-time stamps are not a change');
  assert.match(signature, /!!entry\.user_state\?\.seen_at/);
});
