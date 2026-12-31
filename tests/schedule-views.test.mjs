// The contract between the Scheduling app and the views of public/libraries/schedule-views (docs/architecture/schedule-views.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { schedulingCode as app } from '../public/v1/tests/helpers/scheduling-source.mjs';

const read = (file) => readFileSync(new URL(`../public/libraries/${file}`, import.meta.url), 'utf8');
const core = read('schedule-views/core.js');

function days(timeZone) {
  const window = { matchMedia: () => ({ matches: false }), addEventListener() {}, dispatchEvent() {} };
  const context = { window, globalThis: window, document: { currentScript: null, addEventListener() {} }, localStorage: { getItem: () => null }, console, Date, Intl, Map, Set, Math, URL };
  Object.assign(window, { Date, Intl });
  vm.runInNewContext(read('platform-scheduling/company-time.js'), context);
  window.FirstMateCompanyTime.setZoneForTests(timeZone);
  vm.runInNewContext(core, context);
  return window.FirstMateScheduleViews;
}

test('every view the app offers has files, and its id is a scheduleView the link keeps for Scheduling and for crew', () => {
  const offered = [...app.slice(app.indexOf('const LIBRARY_VIEWS'), app.indexOf('};', app.indexOf('const LIBRARY_VIEWS'))).matchAll(/^\s*(\w+):\{ flag:/gm)].map((match) => match[1]);
  assert.deepEqual(offered, ['team', 'jobs']);
  const manifest = read('apps/firstmate-apps-manifest.js');
  const lists = [...manifest.matchAll(/scheduleView:\{ default:'week', values:\[([^\]]*)\]/g)].map((match) => match[1]);
  assert.equal(lists.length, 2);
  assert.equal(lists[0], lists[1], 'a parameter has one list of values: the last one read wins');
  for (const id of offered) {
    assert.match(core, new RegExp(`\\b${id}:`));
    assert.ok(lists[0].includes(`'${id}'`), id);
    assert.match(read(`schedule-views/${id}.js`), new RegExp(`define\\('${id}'`));
  }
});

test('old links to Routing and the Timeline open the views that replaced them', () => {
  const aliases = app.match(/const VIEW_ALIASES = \{([^}]*)\}/)[1];
  for (const [from, to] of [['appointment_schedule', 'team'], ['routing', 'team'], ['gantt', 'jobs'], ['timeline', 'jobs']]) assert.match(aliases, new RegExp(`${from}:'${to}'`));
});

test('views never read an API, save, or use the window to lay out', () => {
  for (const file of ['team.js', 'jobs.js']) {
    const source = read(`schedule-views/${file}`);
    assert.doesNotMatch(source, /\bfetch\(|PlatformAPI|XMLHttpRequest|localStorage/, file);
    assert.doesNotMatch(source, /innerWidth|setInterval/, file);
  }
  for (const file of ['core.css', 'team.css', 'jobs.css']) {
    const source = read(`schedule-views/${file}`);
    assert.doesNotMatch(source, /@media\s*\((?:max|min)-width/, `${file}: a view follows its own width (@container fsv)`);
  }
});

test('days are the company\'s days, across a clock change', () => {
  const { days: d } = days('America/New_York');
  const start = d.fromKey('2027-03-13');
  assert.equal(start.toISOString(), '2027-03-13T05:00:00.000Z');
  assert.equal(d.addDays(start, 1).toISOString(), '2027-03-14T05:00:00.000Z');
  assert.equal(d.addDays(start, 2).toISOString(), '2027-03-15T04:00:00.000Z', 'the clock went forward');
  assert.equal(d.dayKey(new Date('2027-03-15T03:59:00.000Z')), '2027-03-14');
  assert.equal(d.between(start, d.fromKey('2027-03-20')), 7);
});

test('a change to scheduled items goes through the undo that puts back what it touched', () => {
  for (const [call, writer] of [['saveEventCalendarRange', 1], ['saveAssignmentChange', 1], ['runPlacementSave', 1]]) {
    const at = app.indexOf(`function ${call}(`);
    assert.ok(at > 0, call);
    assert.match(app.slice(at, at + 700), /withScheduleUndo\(/, `${call} ${writer}`);
  }
  assert.match(app, /PlatformUndo/);
});
