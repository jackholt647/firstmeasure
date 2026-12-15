// GP-400 (GP-398): Scheduling's background refreshes (focus, visibility, the 30 s timer and other apps' fm:* events)
// compare what they read with what is drawn and patch only what changed; they never redraw the app and never show a
// loading state (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/libraries/apps/scheduling/app.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = app.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start > 0, name);
  return app.slice(start, app.indexOf('\n  }\n', start));
};

test('the background patch never redraws the app', () => {
  const apply = body('applyBackgroundSchedule');
  assert.doesNotMatch(apply, /\brender\(/, 'no full render');
  assert.doesNotMatch(apply, /innerHTML/, 'no innerHTML');
  assert.match(apply, /if \(html === appliedSchedule\.html && !surfaceChanged\) return;/, 'nothing changed, nothing touched');
  assert.match(apply, /schedulingInUse\(\) \|\| !schedulingSurfaceIdle\(\)/, 'waits while a menu, editor or placement is in use');
  assert.match(apply, /PlatformUI\.patchChildren\(rootEl, html, \{ key:schedulePatchKey \}\)/, 'patches the markup in place');
  assert.match(apply, /bind\(outermost\)/, 'binds only inserted nodes');
});

test('a background load shows no loading state and patches instead of rendering', () => {
  const load = body('loadData');
  assert.match(load, /const patchOnly = background && dataLoaded/);
  assert.match(load, /if \(!patchOnly\) render\(\);/, 'no loading render before a background read');
  assert.match(load, /else if \(patchOnly\) applyBackgroundSchedule\(\);/);
  assert.match(load, /loadedScheduleKey = scheduleDataKey\(\);/);
});

test('every background trigger takes the background path', () => {
  for (const event of ['fm:calendar:refresh', 'fm:dashboard:refresh', 'fm:projects:refresh', 'fm:workforce:updated', 'fm:organization-connections:updated']) {
    assert.match(app, new RegExp(`addEventListener\\('${event}', \\(\\) => backgroundScheduleLoad\\(\\)\\)`), event);
  }
  assert.match(body('refreshScheduleIfStale'), /backgroundScheduleLoad\(\{ whenIdle:true \}\)/);
  assert.match(body('backgroundScheduleLoad'), /scheduleLoad\(\{ background:true \}\)/);
  assert.doesNotMatch(body('backgroundScheduleLoad'), /\brender\(/);
  // Showing the tab again, and the setup and sales-team reads, patch once the schedule is on screen.
  assert.match(app, /onShow: \(\) => \{ restoreScheduleRouteIfBare\(\); loadData\(\{ background:true \}\); \}/);
  assert.match(body('showBackgroundRead'), /if \(dataLoaded && appliedSchedule\.html\) applyBackgroundSchedule\(\);/);
  assert.match(app, /appointmentSetupPending\(\) !== before\) showBackgroundRead\(\);/);
  assert.match(app, /salesTeamState\.none !== before\) showBackgroundRead\(\);/);
});

test('the data key leaves out URL signatures and read times', () => {
  assert.match(body('scheduleDataKey'), /value\.split\('\?'\)\[0\]/);
  assert.match(app, /SCHEDULE_VOLATILE_KEYS = new Set\(\['fetched_at'/);
});

test('the calendars draw themselves: their mounts are opaque to the patch', () => {
  for (const mount of ['id="dashEventCalendarView" class="dash-schedule-view" data-patch-opaque', 'id="dashGanttView" class="dash-schedule-view dash-gantt-view" data-patch-opaque', 'id="${id}" class="dash-schedule-view" data-patch-opaque', 'data-department-routing="${escapeHtml(pane.department)}" data-patch-opaque']) {
    assert.ok(app.includes(mount), mount);
  }
});
