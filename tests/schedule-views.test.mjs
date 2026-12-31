// The contract between the Scheduling app and the views of public/libraries/schedule-views (docs/architecture/schedule-views.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (file) => readFileSync(new URL(`../public/libraries/${file}`, import.meta.url), 'utf8');
const app = read('apps/scheduling/app.js') + read('apps/scheduling/placement.js');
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

test('a lane is one colour in every view: its own, else one of the shared ones, whatever order it was read in', () => {
  const { colored } = days('America/New_York');
  const lane = (id, extra = {}) => ({ key: `organization_user:${id}`, id, kind: 'person', color: '', works: { sales: true, production: false }, ...extra });
  const lanes = [lane('own', { color: '#123456' }), ...Array.from({ length: 20 }, (_, index) => lane(`p${index}`)), lane('van', { kind: 'equipment' })];
  const once = colored(lanes), again = colored([...lanes].reverse());
  const by = new Map(again.map((entry) => [entry.key, entry.color]));
  assert.ok(once.every((entry) => by.get(entry.key) === entry.color));
  assert.equal(once[0].color, '#123456');
  assert.equal(new Set(once.slice(0, 21).map((entry) => entry.color)).size, 21, 'no two alike while there are colours left');
  assert.equal(once[21].color, '');
  // Somebody who takes no work does not take a colour from somebody who does.
  const idle = colored([...lanes, lane('a-office', { works: { sales: false, production: false } })]);
  assert.ok(idle.slice(0, 22).every((entry, index) => entry.color === once[index].color));
  const light = (hex) => { const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((value) => (value <= .03928 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b; };
  once.slice(1, 21).forEach((entry) => assert.ok(1.05 / (light(entry.color) + .05) >= 4.5, `${entry.color} carries white numbers`));
  for (const file of ['apps/scheduling/app.js', 'schedule-views/source.js']) assert.match(read(file), /colored\(/, `${file} gives its lanes their colour`);
});
