import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

/* A schedule refresh that fails while a server restarts is tried again before
 * anyone is told. The app's own function runs here, with a clock driven by hand. */
const source = (await readFile(new URL('../../libraries/apps/scheduling/app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const start = source.indexOf('  const QUIET_REFRESH_TRIES_MS');
const code = source.slice(start, source.indexOf('\n  }\n', start) + 4);

function open(onLine = true) {
  const timers = [];
  const app = new Function('navigator', 'setTimeout', 'clearTimeout', 'backgroundScheduleLoad', `
    let scheduleRefreshFailedAt = 0, quietRefreshTries = 0, quietRefreshTimer = null;
    const clean = (value) => String(value ?? '').trim();
    ${code}
    return { note: noteRefreshOutcome, shown: () => !!scheduleRefreshFailedAt };`)(
    { onLine }, (run, ms) => { timers.push({ run, ms }); return timers.length; }, (id) => { if (id) timers[id - 1].cleared = true; }, () => app.loads++);
  app.loads = 0;
  return Object.assign(app, { waiting: () => timers.filter((t) => !t.cleared && !t.done).map((t) => t.ms), fire: () => { const t = timers.find((x) => !x.cleared && !x.done); t.done = true; t.run(); } });
}
const down = new Error('502');

test('a failure that clears up is never shown, and the next one starts over', () => {
  const app = open();
  app.note(down);
  assert.deepEqual([app.shown(), app.waiting()], [false, [3000]]);
  app.fire();
  assert.equal(app.loads, 1);
  app.note(null);
  assert.deepEqual([app.shown(), app.waiting()], [false, []]);
  app.note(down);
  assert.deepEqual(app.waiting(), [3000]);
});

test('a server that stays down is reported after the tries, until a refresh works', () => {
  const app = open();
  for (const ms of [3000, 8000, 15000]) { app.note(down); assert.deepEqual([app.shown(), app.waiting()], [false, [ms]]); app.fire(); }
  app.note(down);
  assert.deepEqual([app.shown(), app.waiting()], [true, []]);
  app.note(down);
  assert.equal(app.shown(), true);
  app.note(null);
  assert.equal(app.shown(), false);
});

test('offline, or a server that never answers, is reported at once', () => {
  const offline = open(false), slow = open();
  offline.note(down);
  slow.note(new Error('Dashboard projects timed out'));
  assert.deepEqual([offline.shown(), slow.shown()], [true, true]);
});
