// GP-398 / GP-405: the replay viewer's 10-second session list and the live session poll patch what changed: rows by
// session id with "x ago" set in place, new events appended, and the storage calculator and charts kept
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const viewer = readFileSync(new URL('../public/libraries/session-replay/session-replay-viewer.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = viewer.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return viewer.slice(start, viewer.indexOf('\n  }\n', start));
};

test('the session list is patched by session id, never replaced', () => {
  const render = body('renderSessions');
  assert.doesNotMatch(render, /list\.innerHTML/);
  assert.match(render, /rows\.get\(s\.id\)/);
  assert.match(render, /if \(node && node\.fmRow !== html\)/, 'an unchanged row keeps its node');
  assert.match(render, /if \(when\.textContent !== ago\) when\.textContent = ago;/, '"x ago" is set in place');
  assert.match(body('sessionRow'), /<span class="when"><\/span>/, '"x ago" is not part of the compared markup');
  assert.doesNotMatch(body('loadSessions'), /innerHTML/, 'a failed background read keeps the list');
});

test('the live poll appends events and keeps the panels', () => {
  assert.match(body('poll'), /renderAll\(true\);/);
  const events = body('renderEvents');
  assert.doesNotMatch(events, /list\.innerHTML/);
  assert.match(events, /if \(drawn\[index\] === html\) return;/);
  const storage = body('renderStorage');
  assert.match(storage, /if \(live && root\.dataset\.session === n\.s\.id && drawnCards && \$\('growth-chart'\)\) \{/, 'the calculator keeps what was typed');
  assert.match(body('renderPerformance'), /if \(live && root\.dataset\.session === sessionId && drawnCards && \$\('cpu-chart'\)\) \{/);
  assert.doesNotMatch(body('renderDevice'), /root\.innerHTML/);
});
