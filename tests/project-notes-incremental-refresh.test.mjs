// GP-402 (GP-398): project notes refresh in place. A realtime refresh (fm:project-notes:refreshed) compares each note
// card with what it last drew and rebuilds only the cards that changed, so an open note menu, playing audio, loaded
// images and open reply threads survive (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const notes = readFileSync(new URL('../public/libraries/project-notes/project-notes.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/libraries/apps/project-request/app.js', import.meta.url), 'utf8');
const body = (source, name, end = '\n    }\n') => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return source.slice(start, source.indexOf(end, start));
};

test('reconcileRows keeps unchanged rows and builds only changed ones', () => {
  const reconcile = body(notes, 'reconcileRows', '\n  }\n');
  assert.match(reconcile, /current && current\._pnKey === key\) return current/, 'an unchanged row keeps its node');
  assert.match(reconcile, /if \(cursor === node\) \{ cursor = cursor\.nextElementSibling; continue; \}/, 'a node already in place is never moved');
  assert.match(reconcile, /!wanted\.has\(cursor\)\) \{ const next = cursor\.nextElementSibling; cursor\.remove\(\)/, 'rows that go are removed before anything is placed');
  assert.doesNotMatch(reconcile, /parent\.innerHTML|replaceChildren/, 'never redraws the list');
  assert.match(notes, /bindHistoryExtras, reconcileRows\n/, 'exported for the project window');
});

test('the notes workspace patches its cards, replies and author filter', () => {
  const render = body(notes, 'render');
  assert.doesNotMatch(render, /(pinned|history)\.innerHTML/, 'no innerHTML on the note lists');
  assert.match(render, /reconcileRows\(pinned,/);
  assert.match(render, /reconcileRows\(history,/);
  assert.match(render, /if\(!fresh\.has\(note\.id\)\)continue;.*audienceChooser\(host/, 'audience choosers only on new cards');
  assert.match(render, /handle\.host\.hasAttribute\('data-note-audience'\) && !handle\.host\.isConnected\)handle\.destroy\(\)/, 'kept cards keep their chooser');
  assert.match(render, /if\(thread\.node\.parentElement!==root\)root\.append\(thread\.node\)/, 'an open reply thread is not moved');
  const replies = body(notes, 'paintReplyThread');
  assert.doesNotMatch(replies, /innerHTML/);
  assert.match(replies, /reconcileRows\(thread\.list,/);
  assert.match(body(notes, 'syncAuthorFilters'), /patch\(options,optionsHtml/);
  assert.match(body(notes, 'startEdit'), /delete node\._pnKey/, 'a card drawn for editing is built again when the edit ends');
});

test('a background refresh waits while a note menu is open', () => {
  assert.match(notes, /const notified=event=>\{if\(event\.detail\?\.projectId!==entry\.projectId \|\| disposed\)return;if\(menuOpen\(\)\)\{deferredRender=true;return;\}render\(\);\}/);
  assert.match(notes, /container\.addEventListener\('toggle',event=>\{if\(deferredRender && event\.target\.matches\?\.\('\.pn-menu'\) && !menuOpen\(\)\)\{deferredRender=false;render\(\);\}\}/);
});

test('the project window note history patches by note id', () => {
  const render = body(app, 'renderProjectNoteHistory', '\n  }\n');
  assert.match(render, /api\.reconcileRows\(history, rows\)/);
  assert.match(render, /else history\.innerHTML = rows\.map/, 'innerHTML only when the shared library is missing');
  assert.equal((render.match(/history\.innerHTML/g) || []).length, 1);
});

// GP-429: the Filters popover fits the authors there are: a labelled author list with Select all only when there is a
// choice, the author search only once the list is long, and a sentence (not "No matching note authors.") otherwise.
test('the note filter menu adapts to how many authors there are', () => {
  const sync = body(notes, 'syncAuthorFilters');
  assert.match(notes, /<span>Filter by author<\/span>/, 'the author list has a heading');
  assert.match(notes, /placeholder="Search authors…"/, 'the search says what it searches');
  assert.doesNotMatch(notes, /No matching note authors|Deselect All/);
  assert.match(sync, /choosing=rows\.length>1 \|\| \(rows\.length>0 && !allAuthorsSelected\)/, 'one or no author is not a choice');
  assert.match(sync, /searching=rows\.length>=AUTHOR_SEARCH_MIN/, 'search only for a long list');
  assert.match(sync, /authorSearch\.closest\('\.pn-search'\)\.hidden=!searching/);
  assert.match(sync, /\[data-all-authors\]'\)\.hidden=!choosing/, 'no Select all with nothing to select');
  assert.match(sync, /if\(!searching && authorSearch\.value\)authorSearch\.value=''/, 'a hidden search never filters');
});
