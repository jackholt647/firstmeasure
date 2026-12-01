// GP-410: the Photos feed's posts poll patches a post card in place (reaction counts, Like, comment count, comments)
// and waits while the card's composer has focus or a react menu is open (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const feed = readFileSync(new URL('../public/libraries/apps/photos/feed.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = feed.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return feed.slice(start, feed.indexOf('\n  }\n', start));
};

test('the posts poll compares drawn keys and patches cards, never replaces them', () => {
  const poll = body('startFeedPolling');
  assert.doesNotMatch(poll, /replaceWith|innerHTML|bindFeedPosts/, 'no card replacement');
  assert.match(poll, /if\(postDrawnKey\(current\)!==current\.drawnKey\)changedPosts\.push\(post\);/, 'nothing changed, nothing touched');
  assert.match(poll, /if\(feedPostInUse\(card\)\)continue;\s*patchFeedPostCard\(card,post\);/, 'a card in use waits');
  assert.match(body('feedPostInUse'), /\.pf-post-react\.open,\.pf-comment-react\.open/);
  assert.match(body('feedPostInUse'), /\[data-comment-form\],\.pf-comment-edit/);
});

test('the drawn key leaves out URL signatures and whole reply objects', () => {
  assert.match(feed, /const feedKeyText=value=>JSON\.stringify\(value \?\? null,.*item\.split\('\?'\)\[0\]/);
  assert.match(body('postDrawnKey'), /\(current\.replies \|\| \[\]\)\.map\(feedReplyKey\)/);
  assert.doesNotMatch(body('postDrawnKey'), /current\.replies\]/);
});

test('a card is patched inside, and comment rows are kept by id', () => {
  const patch = body('patchFeedPostCard');
  assert.doesNotMatch(patch, /replaceWith|card\.innerHTML/);
  assert.match(patch, /feedCardPainters\.get\(card\)\?\.\(\);/);
  assert.match(patch, /current\.drawnKey=postDrawnKey\(current\);/);
  assert.match(feed, /fetchPost\(post\)\.then\(\(\)=>\{if\(state\.root\?\.contains\(card\)\)patchFeedPostCard\(card,post\);\}\)/, 'the first read patches the stats too');
  assert.match(feed, /if\(cached\.key!==key\)\{const row=commentRow\(message\);if\(cached\.row\)cached\.row\.replaceWith\(row\)/, 'only a changed comment row is rebuilt');
  assert.match(feed, /placeFeedNodes\(comments,top\);/);
});
