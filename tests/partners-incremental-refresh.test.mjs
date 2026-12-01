// GP-410: the Partners conversation poll compares the drawn fields and patches messages by id; it never rewrites the
// list and keeps the last view on an error (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/libraries/apps/partners/app.js', import.meta.url), 'utf8');
const poll = (() => {
  const start = app.indexOf('state.conversationTimer=setInterval(');
  assert.ok(start > 0, 'conversation poll');
  return app.slice(start, app.indexOf('},5000);', start));
})();

test('the conversation poll does nothing when nothing changed and patches by message id', () => {
  assert.doesNotMatch(poll, /innerHTML/, 'no innerHTML');
  assert.doesNotMatch(poll, /replaceChildren/, 'an error never blanks the conversation');
  assert.match(poll, /key===lastKey\)return;/, 'nothing changed, nothing touched');
  assert.match(poll, /patchMessages\(host,page\.items\)/);
  assert.match(app, /data-message-id="\$\{esc\(m\.id\)\}"/, 'rows carry their id');
  assert.match(app, /patch\(host,html,\{key:n=>n\.dataset\?\.messageId/, 'keyed patch');
});

test('the key holds only drawn fields, and the list sticks to the bottom only when it was there', () => {
  assert.match(app, /const messagesKey=items=>JSON\.stringify\(items\.map\(m=>\[m\.id,m\.text,m\.author\?\.name,m\.created_at\]\)\);/);
  assert.match(app, /if\(atBottom\)scroller\.scrollTop=scroller\.scrollHeight;/);
});
