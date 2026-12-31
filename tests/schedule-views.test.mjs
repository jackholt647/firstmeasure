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

test('what is over or finished is in nobody\'s way: it is no double booking', () => {
  const at = (id, hour, more = {}) => ({ id, start: new Date(2027, 0, 4, hour), end: new Date(2027, 0, 4, hour + 2), assignees: [{ key: 'organization_user:ana' }], parent_id: '', all_day: false, ...more });
  const { doubleBooked } = days('America/New_York');
  assert.deepEqual([...doubleBooked([at('a', 9), at('b', 10)])].sort(), ['a', 'b']);
  assert.equal(doubleBooked([at('a', 9, { finished: true }), at('b', 10)]).size, 0);
  assert.equal(doubleBooked([at('a', 9, { done: true }), at('b', 10)]).size, 0);
});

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

function forecastOf({ answer }) {
  const Views = days('America/New_York'), asked = [];
  let changes = 0;
  const window = { FirstMateScheduleViews: Views, addEventListener() {}, removeEventListener() {},
    FirstMateEmbeddableApps: { ensureFiles: async () => {} },
    FirstMateWeather: { day() {}, limitReason: (limit) => limit.reason, forecast: async (org, body) => { asked.push(body); return answer(body, asked.length); } } };
  vm.runInNewContext(read('schedule-views/forecast.js'), { window, Map, Set, WeakMap, Date, Math, JSON, Promise, String, setTimeout: (run, ms) => setTimeout(run, Math.min(ms, 5)), clearTimeout });
  const reader = Views.skyReader({ orgId: () => 'org', changed: () => { changes += 1; } });
  return { Views, reader, asked, changes: () => changes };
}
const settle = () => new Promise((done) => setTimeout(done, 40));

test('the forecast: one question for everything shown, named work that is stopped, nothing for the past or too far ahead', async () => {
  const stops = [{ id: 'wind', reason: 'Gusts 38 mph' }];
  let today;
  const { Views, reader, asked, changes } = forecastOf({ answer: (body) => ({ places: body.places.map((place) => ({ id: place.id, days: [{ date: today, condition: 'clear', limits: place.project_id === 'far' ? stops : [] }] })) }) });
  today = Views.days.dayKey();
  const start = Views.days.startOfDay(), at = (project_id, lat) => ({ id: `e-${project_id}`, project_id, project_title: `Job ${project_id}`, title: 'Roof', place: { lat, lng: -72 }, start, end: Views.days.addDays(start, 1) });
  const items = [at('a', 42), at('b', 42.01), at('far', 44)];
  assert.equal(reader.day(items, today), null, 'not read yet');
  assert.equal(reader.at(items[0], Views.days.dayKey(Views.days.addDays(start, -1))), null);
  assert.equal(reader.at(items[0], Views.days.dayKey(Views.days.addDays(start, 20))), null);
  await settle();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].places.length, 3);
  assert.equal(changes(), 1);
  assert.equal(reader.at(items[0], today).limits.length, 0);
  assert.deepEqual([...reader.day(items, today).limits].map((limit) => limit.reason), ['Job far: Gusts 38 mph']);
  assert.equal(reader.day(items, today), reader.day(items, today), 'the same day is the same object: nothing is drawn again');
  assert.match(reader.warning(items[2]), /Gusts 38 mph/);
  assert.equal(reader.warning(items[0]), '');
  assert.equal(reader.warning({ ...items[2], done: true }), '');
  assert.equal(reader.warning({ ...items[2], kind: 'visit' }), '', 'a work limit is about work');
  await settle();
  assert.equal(asked.length, 1, 'kept');
});

test('the forecast: places that were still being read are asked for again, and a failed read is no forecast', async () => {
  let today;
  const slow = forecastOf({ answer: (body, turn) => (turn === 1 ? { partial: true, places: body.places.map((place) => ({ id: place.id, days: [] })) } : { places: body.places.map((place) => ({ id: place.id, days: [{ date: today, condition: 'rain', limits: [] }] })) }) });
  today = slow.Views.days.dayKey();
  const item = { id: 'e', project_id: 'p', start: slow.Views.days.startOfDay(), place: null };
  slow.reader.at(item, today);
  await settle();
  assert.equal(slow.asked.length, 2);
  assert.equal(slow.reader.at(item, today).condition, 'rain');
  const down = forecastOf({ answer: () => { throw new Error('down'); } });
  down.reader.at(item, today);
  await settle();
  assert.equal(down.reader.at(item, today), null);
  assert.equal(down.asked.length, 1, 'not asked over and over');
});

test('without the switch nothing of the forecast is loaded or asked', () => {
  const Views = days('America/New_York'), sky = Views.sky({ orgId: () => 'org', changed() { assert.fail('nothing changes'); } });
  const item = { id: 'e', project_id: 'p', start: Views.days.startOfDay() };
  assert.equal(sky.on(), false);
  assert.equal(sky.at(item, Views.days.dayKey()), null);
  assert.equal(sky.html(null, 'icon') + sky.warning(item), '');
  for (const file of ['team.js', 'jobs.js']) assert.doesNotMatch(read(`schedule-views/${file}`), /FirstMateWeather/, `${file} asks its source`);
});
