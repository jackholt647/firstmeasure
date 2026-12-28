// GP-401 (GP-398): the background refreshes of Comms (call center, project Comms tab, phone tray and modal, calling
// runtime) and the Chat inbox compare what they read with what they drew and patch only what changed; none of them
// redraws a whole list or panel (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const workspace = read('apps/comms/workspace.js');
const project = read('apps/comms/project.js');
const modal = read('apps/comms/phone-modal.js');
const tray = read('apps/comms/phone-tray.js');
const runtime = read('apps/comms/calling-runtime.js');
const chat = read('apps/chat/app.js');
const audio = read('audio-notes/audio-notes.js');

/** The source of one function, up to the next function declared at the same or an outer level. */
function body(source, name){
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const indent = source.lastIndexOf('\n', start);
  const prefix = source.slice(indent + 1, start).match(/^\s*/)[0];
  const rest = source.slice(start + 1);
  const next = rest.search(new RegExp(`\\r?\\n {0,${prefix.length}}(async )?function |\\r?\\n {0,${prefix.length}}const `));
  return next < 0 ? source.slice(start) : source.slice(start, start + 1 + next);
}

test('Communications calls: every view is patched, keyed by row, and a refresh that fails keeps what is drawn', () => {
  assert.match(body(workspace, 'paint'), /PlatformUI\?\.patchChildren/);
  assert.match(body(workspace, 'paint'), /key:node=>node\.dataset\?\.row/);
  // The one place that may write a list whole is paint's fallback; the views below only paint.
  for (const view of ['mountLists', 'mountManager', 'mountCall', 'mountCalls']) assert.doesNotMatch(body(workspace, view), /(people|list|body|rail)\.innerHTML=/, view);
  assert.equal(workspace.match(/if\(!state\.loaded\)draw\(\);/g).length, 3, 'lists, manager and calls show an error only before they have loaded');
  assert.match(workspace, /if\(quiet&&before===JSON\.stringify\(\[state\.call,state\.artifacts\]\)\)return;/, 'an unchanged call is not drawn again');
});

test('project Comms tab: the poll patches rows by id and compares the overview by what it draws', () => {
  const container = body(project, 'patchContainer');
  assert.match(container, /patchInto\(container, html, options\.bind\)/);
  assert.doesNotMatch(container, /container\.innerHTML/);
  assert.match(body(project, 'patchInto'), /patch\(target, html, \{ key:patchKey, added:/);
  assert.match(project, /const patchKey = \(node\) => node\.dataset\?\.coThread \|\| node\.dataset\?\.coSmsThread \|\| node\.dataset\?\.coChat \|\| node\.dataset\?\.coMailMsg/);
  const sync = body(project, 'syncView');
  assert.doesNotMatch(sync, /signatureOf\(overview\)/, 'no JSON of the raw overview');
  assert.doesNotMatch(sync, /renderOverview\(/, 'the overview is not rebuilt');
  assert.match(sync, /const html = root \? overviewHtml\(\) : ''/);
  assert.match(sync, /patchInto\(root, html, bindOverview\)/);
  assert.match(project, /data-co-feed="\$\{esc\(clean\(message\.id\)\)\}"/);
});

test('phone modal and tray: recent calls are patched by id and untouched when unchanged', () => {
  const recent = body(modal, 'refreshRecent');
  assert.doesNotMatch(recent, /list\.innerHTML=state\.recent/);
  assert.match(recent, /else if\(list\.fmRecentHtml!==html\)patch\(list,html,\{key:node=>node\.dataset\?\.recent\|\|null\}\)/);
  assert.match(recent, /&&!background\)listMessage/, 'a failed background refresh keeps the list');
  assert.match(body(tray, 'loadMiniHistory'), /patchRecent\(items,/);
  assert.doesNotMatch(body(tray, 'loadMiniHistory'), /items\.innerHTML/);
  assert.match(body(tray, 'patchRecent'), /if\(items\.fmRecentHtml===html\)return;/);
  assert.match(body(tray, 'update'), /if\(compact\.fmHtml!==compactHtml\)/, 'the minimized controls are redrawn only when they change');
});

test('calling runtime: the call panel is patched, and polls and phone updates redraw only on a drawn change', () => {
  assert.match(body(runtime, 'render'), /paintPanel\(el,`<header class="fmcp-header">/);
  assert.match(body(runtime, 'paintPanel'), /patch\(el,html\)/);
  assert.match(runtime, /data-flow-slot data-patch-opaque/, 'the script player keeps its slot');
  assert.match(runtime, /else if\(state\.call&&state\.drawnSdk!==sdkKey\(\)\)render\(\);/, 'a callUpdate redraws only a drawn change');
  assert.doesNotMatch(runtime, /else if\(state\.call\)render\(\);/);
});

test('Chat: the inbox list and the open thread are patched; the composer survives', () => {
  const list = body(chat, 'updateList');
  assert.doesNotMatch(list, /innerHTML/);
  assert.match(list, /patchRegion\(list, html, bindListRows, \(node\) => node\.dataset\?\.conversation \|\| node\.dataset\?\.searchHit \|\| node\.dataset\?\.listKey \|\| null\)/);
  const shell = body(chat, 'renderThreadShell');
  assert.match(shell, /if \(drawn && patchHelper\(\) && col\.dataset\.thread === shown\) \{\s*patchRegion\(drawn, top, wireThreadActions\);\s*renderMessages\(false\);\s*return;/);
  assert.doesNotMatch(body(chat, 'wireThreadActions'), /fmchat-input/, 'patching the header never rewires the composer');
  assert.match(body(chat, 'renderMessages'), /patchRegion\(mount, parts\.join\(''\)\)/);
  assert.doesNotMatch(body(chat, 'renderMessages'), /mount\.innerHTML/);
  assert.doesNotMatch(body(chat, 'renderCommsMessages'), /mount\.innerHTML/);
});

test('audio notes: a player survives a patch of the list around it', () => {
  assert.match(body(audio, 'playerHtml'), /data-fm-audio-player data-patch-opaque/);
  assert.match(body(audio, 'hydrate'), /mount\.fmAudioHydrated/);
  assert.doesNotMatch(body(audio, 'hydrate'), /dataset\.hydrated/, 'no attribute the markup does not have');
});
