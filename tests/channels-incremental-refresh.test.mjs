// GP-402: Channels' background refreshes (realtime, the scheduled-message poll, channel list reloads, the shared
// conversation poll) reconcile rows by id and never clear the list, sidebar, header, thread or pins
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/channels-ui/channels-ui.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = source.search(new RegExp(`\\n {2,4}(async )?function ${name}\\(`));
  assert.ok(start > 0, name);
  const indent = source.slice(start + 1).match(/^ */)[0];
  return source.slice(start, source.indexOf(`\n${indent}}\n`, start + 1));
};

test('the message list is reconciled, not cleared, and background updates keep the reader where they are', () => {
  const render = body('renderMessages');
  assert.doesNotMatch(render, /list\.innerHTML/, 'no innerHTML on the list');
  assert.match(render, /reconcileChildren\(list, nodes\)/);
  assert.match(render, /keptMessageRow\(existing, message/);
  assert.match(body('refreshActiveMessages'), /renderMessages\(\{ keepScroll: true \}\)/);
  const incoming = body('applyIncomingMessage');
  assert.doesNotMatch(incoming, /renderMessages\(\)/, 'realtime never scrolls a reader to the bottom');
  assert.match(body('openThread'), /renderMessages\(\{ keepScroll: true \}\)/);
});

test('a row is reused while what it draws is unchanged, compared without URL signatures', () => {
  assert.match(body('keptMessageRow'), /row\._rowKey === key\) return row/);
  assert.match(source, /const unsignedKey = .*_auto_translation_requested/);
  assert.match(source, /signature\|expires\|token\|x-amz-/);
  assert.match(body('messageRowKey'), /messageRowEpoch/);
  assert.match(source, /handlePreferencesUpdated = \(\) => \{ messageRowEpoch \+= 1;/);
  // An in-place replacement is remembered, so the next refresh does not rebuild it.
  assert.match(body('replaceMessage'), /replacement\._rowKey = messageRowKey\(/);
});

test('the sidebar, header and tabs are patched or left alone', () => {
  const sidebar = body('renderSidebar');
  assert.doesNotMatch(sidebar, /sidebar\.innerHTML/);
  assert.match(sidebar, /reconcileChildren\(sidebar, nextTop\)/);
  assert.match(sidebar, /keptSideItem\(itemsExisting, channel\)/);
  assert.match(body('renderHeader'), /if \(header\._headerKey === headerKey && header\.isConnected\) return;/);
  assert.match(body('renderTabs'), /if \(tabsBar\._tabsKey === key && tabsBar\.childElementCount\) return;/);
});

test('the thread, pins, files and huddle card refresh in place', () => {
  const panel = body('renderPanel');
  assert.match(panel, /reconcileChildren\(currentBody, nodes\)/, 'open thread reconciled');
  assert.match(panel, /reconcileChildren\(currentBody, state\.pinned\?\.length/, 'open pins panel reconciled');
  assert.doesNotMatch(body('renderResourceLikeMessages'), /innerHTML/);
  assert.match(source, /void refreshFilesTab\(\);/, 'files tab re-read without the spinner');
  assert.doesNotMatch(source, /void openChannelTab\('files'\)/);
  assert.match(body('refreshFilesTab'), /if \(unsignedKey\(resources\) === unsignedKey\(state\.resources \|\| \[\]\)\) return;/);
  assert.match(source, /else if \(changed\) renderHuddle\(\);\n/, 'realtime huddle refresh diffs like the poll');
});

test('the shared conversation poll keeps messages already drawn', () => {
  const start = source.indexOf('const buildConversation = (body) => {');
  const conversation = source.slice(start, source.indexOf('return ()=>{closed=true;', start));
  assert.doesNotMatch(conversation, /list\.innerHTML/);
  assert.match(conversation, /reconcileChildren\(list,/);
});

test('reconcileChildren keeps nodes that stay and moves none of them', () => {
  const start = source.indexOf('  function reconcileChildren(');
  const code = source.slice(start, source.indexOf('\n  }\n', start) + 4);
  const reconcileChildren = new Function(`${code}; return reconcileChildren;`)();
  // A tiny DOM stand-in: a parent with an ordered child list.
  const parent = { nodes: [], get firstChild() { return this.nodes[0] || null; },
    insertBefore(node, ref) { moves.push(node.id); this.nodes = this.nodes.filter((n) => n !== node); const i = ref ? this.nodes.indexOf(ref) : this.nodes.length; this.nodes.splice(i, 0, node); node.parent = this; } };
  const make = (id) => ({ id, parent: null, get nextSibling() { const list = this.parent.nodes; return list[list.indexOf(this) + 1] || null; }, remove() { this.parent.nodes = this.parent.nodes.filter((n) => n !== this); } });
  let moves = [];
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(make);
  reconcileChildren(parent, [a, b, c]);
  moves = [];
  reconcileChildren(parent, [a, c, d]); // b removed, d appended
  assert.deepEqual(parent.nodes.map((n) => n.id), ['a', 'c', 'd']);
  assert.deepEqual(moves, ['d'], 'only the new node is inserted; a and c are never moved');
});
