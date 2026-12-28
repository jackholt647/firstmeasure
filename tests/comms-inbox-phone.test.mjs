// GP-687: the Communications tab on a phone and its assistant. The header search is hidden on Communications tabs
// (Portal.topbar.hidePhoneSearch) and the inbox has its own communications search; the inbox's layout follows its own
// width; there is no Comms AI of its own: the page's assistant is told what the inbox shows and reads it through the
// published comms actions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const chat = read('libraries/apps/chat/app.js');
const workspace = read('libraries/apps/comms/workspace.js');
const css = read('libraries/apps/comms/communications.css');
const actions = read('v1/platform/publication/action-adapters.ts');
const bundles = read('v1/platform/publication/permission-bundles.ts');

test('no agent of its own: no Ask AI button, no comms agent thread, the page assistant gets the inbox context', () => {
  assert.doesNotMatch(chat, /data-agent-toggle|fmchat-ai-toggle|fmchat-agent-|AgentsAPI|toggleAgentPanel|state\.agent\b/);
  assert.match(chat, /window\.Portal\.assistantContext\.set\(tab, assistantDetail\)/);
  assert.match(chat, /\['chat', 'chat\.inbox'\]/);
  for (const key of ['conversation_id', 'conversation_channel', 'inbox_channel', 'inbox_filter']) assert.match(chat, new RegExp(`detail\\.${key}|${key}:`), key);
  for (const id of ['comms.inbox.list', 'comms.inbox.search', 'comms.conversation.read']) {
    assert.match(actions, new RegExp(`id:"${id.replace(/\./g, '\\.')}"[^\\n]*effect:"read"`), id);
    assert.match(bundles, new RegExp(`view_comms: \\{ actions: \\[[^\\]]*"${id.replace(/\./g, '\\.')}"`), `${id} in view_comms`);
  }
});

test('phone: Communications tabs hide the header search; the inbox has its own search and a status picker', () => {
  assert.match(workspace, /Portal\.topbar\?\.hidePhoneSearch\?\.\(tab\)/);
  assert.match(workspace, /if\(options\.projectId\)return mountCalls\(root,options\);\s*hideHeaderSearch\(options\.standalone\?`chat\.\$\{options\.standalone\}`:'chat'\)/);
  assert.match(chat, /<input type="search" data-inbox-search/);
  assert.match(chat, /<select class="fmchat-filter-select" data-filter-select/);
  assert.match(chat, /commsApi\(\)\.search\(orgId\(\), \{ q: query/);
});

test('the inbox lays out by its own width, read from a ResizeObserver and written only when it changes', () => {
  assert.match(chat, /const sizeFor = \(width\) => width <= 760 \? 'phone' : width <= 980 \? 'mid' : 'wide'/);
  assert.match(chat, /if \(shell\.dataset\.size !== size\) shell\.dataset\.size = size;/);
  assert.match(chat, /\.fmchat-shell\[data-size=phone\]:not\(\.list-mode\) \.fmchat-list-col/);
  assert.doesNotMatch(chat, /@media\(max-width:(820|1180)px\)\{\.fmchat-main/);
  assert.doesNotMatch(css, /\.fmcm-inbox \.fmchat-main\{grid-template-columns/, 'communications.css leaves the inbox grid to the inbox');
});

test('an HTML-only email shows its words, never an empty bubble', () => {
  assert.match(chat, /String\(message\.text \|\| ''\)\.trim\(\) \|\| htmlText\(message\.html\)/);
  assert.match(chat, /new DOMParser\(\)\.parseFromString/);
});
