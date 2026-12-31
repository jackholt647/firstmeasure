// GP-783: Team (public/libraries/schedule-views/team.js), with a made-up source, on a mouse and under a finger.
// docs/architecture/schedule-views.md, "Team". Run with CHROME_PATH set. The browser is shared; each test has its own page.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const LIB = new URL('../public/libraries/', import.meta.url);
let starting = null;
const chrome = () => starting ||= chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--no-sandbox'] });
after(async () => (await starting)?.close());

const ANN = 'organization_user:ann', BOB = 'organization_user:bob', CREW = 'resource_group:crew', VAN = 'equipment:van';

/* Two salespeople, a crew and a van on Monday January 4, 2027, New York. `calls` is what the view asked for. */
function installSource() {
  const Views = window.FirstMateScheduleViews, V = Views.days;
  window.makeSource = (options = {}) => {
    const at = (clock, day = 4) => V.date(`2027-01-${String(day).padStart(2, '0')}T${clock}:00-05:00`);
    const who = (key) => ({ key, kind: key.split(':')[0], id: key.split(':')[1], name: key.split(':')[1] });
    const visit = (id, from, until, key, extra = {}) => ({ id, kind: 'visit', type: 'Estimate', title: 'Estimate', project_id: `p_${id}`, project_title: `${id} roof`, address: `12 ${id} St, Springfield`, place: null, department_ids: [], start: at(from), end: at(until), all_day: false,
      parent_id: '', depends_on: [], assignees: key ? [who(key)] : [], equipment: [], color: '', icon: '', locked: false, done: false, cancelled: false, span: false, warnings: [], raw: {}, ...extra });
    let all = [
      visit('Mill', '09:00', '10:00', 'organization_user:ann'), visit('Dwight', '10:15', '11:15', 'organization_user:ann'), visit('Pine', '14:00', '15:00', 'organization_user:ann', { locked: true }),
      visit('Free', '13:00', '14:00', ''),
      { ...visit('Reroof', '00:00', '00:00', 'resource_group:crew'), kind: 'job', title: 'Reroof', start: V.fromKey('2027-01-04'), end: V.fromKey('2027-01-07'), all_day: true, equipment: [{ key: 'equipment:van', id: 'van', name: 'Van' }] }
    ];
    if (options.empty) all = [];
    const lanes = Views.colored([
      { key: 'organization_user:ann', kind: 'person', id: 'ann', name: 'Ann Lee', works: { sales: true, production: false } },
      { key: 'organization_user:bob', kind: 'person', id: 'bob', name: 'Bob Ray', works: { sales: true, production: false } },
      { key: 'resource_group:crew', kind: 'group', id: 'crew', name: 'Crew One', works: { sales: false, production: true } }
    ].map((lane) => ({ photo: '', color: '', icon: '', department_ids: [], member_ids: [], ...lane })));
    const van = { key: 'equipment:van', kind: 'equipment', id: 'van', name: 'Van', icon: 'fa-truck', department_ids: [], member_ids: [], works: { sales: false, production: true } };
    const listeners = new Set(), calls = [], stamp = (value) => value && new Date(value).toISOString();
    const drives = { 'Mill>Dwight': 25, 'Dwight>Pine': 20 };
    const source = {
      calls, plan: null, picked: null, canEdit: () => options.readOnly !== true,
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      ping: () => listeners.forEach((listener) => listener()),
      put(id, patch) { all = all.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)); },
      items: ({ from, until }) => all.filter((entry) => entry.start < until && entry.end > from).sort((a, b) => a.start - b.start),
      item: (id) => all.find((entry) => entry.id === id) || null,
      lanes: ({ equipment = false } = {}) => (options.empty ? [] : equipment ? [...lanes, van] : lanes),
      departments: () => [], typesShown: () => ({ sales: true, production: true, other: true }),
      // Bob works from noon; nothing limits the others.
      availability: (key, day) => (key === 'resource_group:crew' && source.off ? { status: 'off', available: [] } : key === 'organization_user:bob' ? { status: 'part', available: [{ from: `${day}T17:00:00Z`, until: `${day}T22:00:00Z` }] } : null),
      doubleBooked: Views.doubleBooked, warnings: () => '', placing: () => source.picked, forecast: () => null, waiting: () => [],
      routes: {
        drive: () => (from, to) => drives[`${from}>${to}`] ?? null,
        async preview(asked) { calls.push(['preview', asked.day, asked.lanes.join()]); return source.plan; },
        async apply(plan) { calls.push(['apply', plan.changes.map((change) => `${change.event_id}>${change.to}`).join()]); plan.changes.forEach((change) => source.put(change.event_id, { assignees: [who(change.to)] })); source.ping(); return { ok: true }; }
      },
      actions: {
        async move(id, change) { calls.push(['move', id, stamp(change.start), stamp(change.end), change.from, change.to]); source.put(id, { ...(change.start ? { start: change.start, end: change.end } : {}), ...(change.to ? { assignees: [who(change.to)] } : {}) }); source.ping(); },
        create(target) { calls.push(['create', stamp(target.start), stamp(target.end), target.assignee]); },
        async place(target) { calls.push(['place', stamp(target.start), target.assignee]); },
        async holdEquipment(id, from, to) { calls.push(['equipment', id, from, to]); },
        async toggleAvailability(key, day) { calls.push(['day off', key, day]); source.off = !source.off; source.ping(); },
        open(id) { calls.push(['open', id]); }
      }
    };
    return source;
  };
}

async function page(t, { width = 1300, height = 760, touch = false, range = 'day', state = { map: false }, options = {}, phone = false, dark = false } = {}) {
  const context = await (await chrome()).newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, timezoneId: 'Asia/Tokyo' });
  t.after(() => context.close());
  const p = await context.newPage();
  p.setDefaultTimeout(5000);
  p.problems = [];
  p.on('pageerror', (error) => p.problems.push(String(error)));
  await p.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html${dark ? ' data-fm-theme="dark"' : ''}><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{height:100%;margin:0;font-family:sans-serif}</style><div id="host"></div>` });
    if (!path.startsWith('/libraries/')) return route.abort();
    return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript; charset=utf-8', body: readFileSync(new URL(path.replace('/libraries/', ''), LIB), 'utf8') });
  });
  await p.goto('https://team.test/');
  for (const file of ['platform-scheduling/company-time.js', 'platform-ui/platform-ui.js', 'schedule-views/core.js']) await p.addScriptTag({ url: `/libraries/${file}` });
  await p.evaluate(() => window.FirstMateCompanyTime.setZoneForTests('America/New_York'));
  await p.evaluate(installSource);
  await p.evaluate(async ({ range, state, options, phone }) => {
    const Views = window.FirstMateScheduleViews;
    await Views.load('team');
    window.source = window.makeSource(options);
    window.changes = [];
    window.view = Views.mount('team', document.getElementById('host'), { source: window.source, date: Views.days.fromKey('2027-01-04'), range, state, phone: () => phone, onChange: (patch) => window.changes.push(patch) });
  }, { range, state, options, phone });
  await p.waitForTimeout(260);
  return p;
}
const calls = (p) => p.evaluate(() => window.source.calls.splice(0));
const middle = async (p, selector) => { const box = await p.locator(selector).first().boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
/** Where an hour is in a lane's row, in the middle of it. */
const spot = (p, lane, hours) => p.evaluate(([lane, hours]) => {
  const track = document.querySelector(`.fst-row[data-lane="${lane}"] .fst-track`), box = track.getBoundingClientRect();
  return [box.left + hours * parseFloat(getComputedStyle(track.closest('.fst-grid')).getPropertyValue('--h')), box.top + box.height / 2];
}, [lane, hours]);
async function drag(p, from, to, during = null) {
  await p.mouse.move(...from); await p.mouse.down(); await p.mouse.move(from[0] + 8, from[1], { steps: 2 }); await p.mouse.move(...to, { steps: 6 });
  if (during) await during();
  await p.mouse.up();
  await p.waitForTimeout(40);
}

test('a day: numbered stops, the drive between them, one too late, thin rows and one colour a lane', async (t) => {
  const p = await page(t);
  const seen = await p.evaluate(() => {
    const row = (key) => document.querySelector(`.fst-row[data-lane="${key}"]`), stop = (id) => document.querySelector(`[data-item="${id}"]`);
    return {
      first: document.querySelector('.fst-row').dataset.lane, numbers: [...row('organization_user:ann').querySelectorAll('.fst-n')].map((node) => node.textContent),
      late: stop('Dwight').classList.contains('late'), tip: stop('Dwight').title || stop('Dwight').dataset.fmTooltip, onTime: stop('Pine').classList.contains('late'), legs: document.querySelectorAll('.fst-leg').length,
      busy: row('organization_user:ann').offsetHeight, idle: row('organization_user:bob').offsetHeight, shade: row('organization_user:bob').querySelectorAll('.fst-shade').length,
      same: window.source.lanes().every((lane) => row(lane.key).style.getPropertyValue('--c') === lane.color), colours: new Set(window.source.lanes().map((lane) => lane.color)).size
    };
  });
  assert.equal(seen.first, '', 'what nobody has comes first');
  assert.deepEqual(seen.numbers, ['1', '2', '3']);
  assert.equal(seen.late, true);
  assert.match(seen.tip, /10 min short after 12 Mill St/);
  assert.equal(seen.onTime, false);
  assert.equal(seen.legs, 2);
  assert.ok(seen.idle < seen.busy * .7, `${seen.idle} of ${seen.busy}`);
  assert.equal(seen.shade, 2, 'before noon and after five');
  assert.equal(seen.same, true, 'the row wears the lane\'s own colour');
  assert.equal(seen.colours, 3);
  assert.deepEqual(p.problems, []);
});

test('drag to another person and hour, off hours and a double booking show, resize, and Escape', async (t) => {
  const p = await page(t);
  await drag(p, await middle(p, '[data-item="Mill"]'), await spot(p, BOB, 9.5), async () => assert.equal(await p.locator('.fst-land.away').count(), 1, 'Bob starts at noon'));
  assert.deepEqual(await calls(p), [['move', 'Mill', undefined, undefined, ANN, BOB]], 'the same time: only who changes');
  await drag(p, await middle(p, '[data-item="Free"]'), await spot(p, ANN, 14.5), async () => assert.equal(await p.locator('.fst-land.clash').count(), 1));
  assert.deepEqual(await calls(p), [['move', 'Free', '2027-01-04T19:00:00.000Z', '2027-01-04T20:00:00.000Z', null, ANN]]);
  const [x, y] = await middle(p, '[data-item="Dwight"]'), edge = await p.locator('[data-item="Dwight"]').boundingBox();
  await drag(p, [edge.x + edge.width - 3, y], await spot(p, ANN, 12));
  assert.deepEqual((await calls(p)).map((call) => call.slice(0, 4)), [['move', 'Dwight', '2027-01-04T15:15:00.000Z', '2027-01-04T17:00:00.000Z']]);
  // A locked one stays, and Escape lets go of the other.
  await drag(p, await middle(p, '[data-item="Pine"]'), await spot(p, BOB, 14));
  await drag(p, [x, y], await spot(p, BOB, 14), () => p.keyboard.press('Escape'));
  await p.waitForTimeout(260);
  assert.deepEqual((await calls(p)).filter((call) => call[0] === 'move'), []);
  assert.equal(await p.locator('.fst-land').count(), 0);
  assert.deepEqual(p.problems, []);
});

test('an empty hour makes an event, picked work goes there, a tap opens, and read only does neither', async (t) => {
  const p = await page(t);
  await p.mouse.click(...await spot(p, BOB, 13));
  const [made] = await calls(p);
  assert.equal(made[0], 'create'); assert.equal(made[3], BOB); assert.match(made[1], /^2027-01-04T1[78]:/);
  await p.locator('[data-item="Mill"]').click();
  assert.deepEqual(await calls(p), [['open', 'Mill']]);
  await p.evaluate(() => { window.source.picked = { id: 'w', kind: 'sales', days: 1 }; window.source.ping(); });
  await p.waitForTimeout(40);
  await p.mouse.click(...await spot(p, BOB, 13));
  assert.equal((await calls(p))[0][0], 'place');
  const still = await page(t, { options: { readOnly: true } });
  await still.mouse.click(...await spot(still, BOB, 13));
  await drag(still, await middle(still, '[data-item="Mill"]'), await spot(still, BOB, 13));
  assert.deepEqual((await calls(still)).filter((call) => call[0] !== 'open'), []);
});

const PLAN = { ok: true, status: 'ready', drive_minutes: { before: 95, after: 40 }, routes: [], left_out: [{ event_id: 'Pine', project_title: 'Pine roof', reason: 'locked' }], changes: [{ event_id: 'Free', project_id: 'p_Free', project_title: 'Free roof', start_at: '2027-01-04T18:00:00.000Z', end_at: '2027-01-04T19:00:00.000Z', from: '', to: BOB, to_name: 'Bob Ray', event_revision: 0 }] };
test('the button beside a name gives the day off and takes it back; read only has none', async (t) => {
  const p = await page(t), button = p.locator('[data-dayoff="resource_group:crew"]');
  for (const off of ['true', 'false']) {
    await p.locator('.fst-row[data-lane="resource_group:crew"] .fst-who').hover();
    await button.click();
    await p.waitForFunction((on) => document.querySelector('[data-dayoff="resource_group:crew"]').getAttribute('aria-pressed') === on, off);
    assert.deepEqual(await calls(p), [['day off', 'resource_group:crew', '2027-01-04']]);
    assert.equal(await p.locator('.fst-row.off').count(), off === 'true' ? 1 : 0);
  }
  assert.equal(await p.locator('.fst-row.none [data-dayoff]').count(), 0);
  const still = await page(t, { options: { readOnly: true } });
  assert.equal(await still.locator('[data-dayoff]').count(), 0);
});

const planRoute = (p) => p.evaluate(() => window.view.header().actions.find((action) => action.id === 'plan').run());

test('Plan route shows ghosts, the driving and what is left out; Apply is one call, Discard and a change drop it', async (t) => {
  const p = await page(t);
  await p.evaluate((plan) => { window.FirstMateScheduleViews.days.dayKey = ((real) => (value) => (value === undefined ? '2027-01-04' : real(value)))(window.FirstMateScheduleViews.days.dayKey); window.source.plan = plan; }, PLAN);
  await planRoute(p);
  await p.waitForTimeout(300);
  assert.deepEqual(await calls(p), [['preview', '2027-01-04', [ANN, BOB, CREW].join()]]);
  assert.equal(await p.locator(`.fst-row[data-lane="${BOB}"] .fst-stop.ghost`).count(), 1);
  assert.equal(await p.locator('.fst-row[data-lane=""] .fst-stop.out').count(), 1);
  assert.match(await p.locator('.fst-plan-sum').innerText(), /40 min driving\s+was 1 h 35/);
  await p.locator('[data-left-out]').click();
  await p.waitForTimeout(260);
  assert.match(await p.locator('.fst-left').innerText(), /Pine roof\s+Locked/);
  await p.locator('[data-discard]').click();
  await p.waitForTimeout(260);
  assert.equal(await p.locator('.ghost').count() + await p.locator('.fst-plan').count(), 0);
  // Somebody moves one of its visits meanwhile: the plan no longer stands.
  await planRoute(p);
  await p.evaluate(() => { window.source.put('Free', { locked: true }); window.source.ping(); });
  await p.waitForTimeout(300);
  assert.equal(await p.locator('.ghost').count(), 0);
  await p.evaluate(() => { window.source.put('Free', { locked: false }); window.source.ping(); });
  await calls(p);
  await planRoute(p);
  await p.waitForTimeout(300);
  await p.locator('[data-apply]').click();
  await p.waitForTimeout(300);
  assert.deepEqual((await calls(p)).filter((call) => call[0] !== 'preview'), [['apply', `Free>${BOB}`]]);
  assert.equal(await p.locator(`.fst-row[data-lane="${BOB}"] [data-item="Free"]:not(.ghost)`).count(), 1);
  // No drive times: it says so and changes nothing.
  await p.evaluate(() => { window.source.plan = { ok: true, status: 'no_travel_times', changes: [], left_out: [], routes: [], drive_minutes: { before: 0, after: 0 } }; });
  await planRoute(p);
  assert.match(await p.locator('.fst-plan.note').innerText(), /No drive times/);
  assert.equal(await p.locator('.ghost').count(), 0);
  assert.deepEqual(p.problems, []);
});

test('a week: bars across their days, load a day, equipment rows, and a drop on another day keeps the clock', async (t) => {
  const p = await page(t, { range: 'week', state: { equipment: true } });
  const bar = await p.locator(`.fst-row[data-lane="${CREW}"] [data-item="Reroof"]`).boundingBox(), day = await p.locator('.fst-day').nth(1).boundingBox();
  assert.ok(Math.abs(bar.x - day.x) < 6 && bar.width > day.width * 2.8, 'Monday to Wednesday');
  assert.equal(await p.locator(`.fst-row[data-lane="${CREW}"] .fst-week i`).evaluateAll((nodes) => nodes.filter((node) => node.style.getPropertyValue('--f') !== '0').length), 3);
  await p.locator(`.fst-row[data-lane="${VAN}"] [data-take]`).click();
  assert.deepEqual(await calls(p), [['equipment', 'Reroof', VAN, null]], 'one tap takes the van off');
  const thursday = await p.locator('.fst-day').nth(4).boundingBox(), row = await p.locator(`.fst-row[data-lane="${BOB}"]`).boundingBox();
  await drag(p, await middle(p, '[data-item="Mill"]'), [thursday.x + thursday.width / 2, row.y + row.height / 2]);
  assert.deepEqual(await calls(p), [['move', 'Mill', '2027-01-07T14:00:00.000Z', '2027-01-07T15:00:00.000Z', ANN, BOB]]);
  assert.deepEqual(p.problems, []);
});

test('a refresh that changes nothing redraws nothing, and one during a drag waits', async (t) => {
  const p = await page(t);
  await p.evaluate(() => { window.touched = 0; new MutationObserver((records) => { window.touched += records.length; }).observe(document.querySelector('.fst-grid'), { subtree: true, childList: true, attributes: true, characterData: true }); window.source.ping(); });
  await p.waitForTimeout(80);
  assert.equal(await p.evaluate(() => window.touched), 0);
  await drag(p, await middle(p, '[data-item="Mill"]'), await spot(p, BOB, 13), async () => {
    await p.evaluate(() => { window.source.put('Dwight', { title: 'Later', project_title: 'Later' }); window.source.ping(); });
    assert.equal(await p.locator('[data-item="Mill"].lifted').count(), 1);
  });
  assert.equal((await calls(p))[0][0], 'move');
});

test('a phone: one person, their drives, a swipe to the next, and the tray gives a visit away or moves it', async (t) => {
  const p = await page(t, { width: 390, height: 780, touch: true, phone: true });
  assert.equal(await p.locator('.fst-one').getAttribute('data-lane'), ANN, 'whoever has work comes first');
  assert.match(await p.locator('.fst-li-leg.short').innerText(), /25 min · 10 min short/);
  await p.locator('[data-hand="Mill"]').tap();
  await p.waitForTimeout(300);
  await p.locator('[data-when]').evaluate((input) => { input.value = '15:30'; input.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.match(await p.locator('.fst-when span').innerText(), /3:30/);
  await p.locator(`[data-give="${BOB}"]`).tap();
  await p.waitForTimeout(300);
  assert.deepEqual(await calls(p), [['move', 'Mill', '2027-01-04T20:30:00.000Z', '2027-01-04T21:30:00.000Z', ANN, BOB]]);
  await p.locator('.fst-tray, .fst-tray-shade').first().waitFor({ state: 'detached' });
  const cdp = await p.context().newCDPSession(p), touch = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point[0], y: point[1] }] : [] });
  await touch('touchStart', [330, 400]);
  for (let step = 1; step <= 6; step += 1) await touch('touchMove', [330 - step * 40, 400]);
  await touch('touchEnd');
  await p.locator(`.fst-one[data-lane="${BOB}"]`).waitFor();
  await p.waitForTimeout(260);
  // A finger that stays picks a visit up; a face takes it.
  const [x, y] = await middle(p, '[data-item="Mill"]'), face = await middle(p, '[data-pick=""]');
  await touch('touchStart', [x, y]);
  await p.locator('.lifted').waitFor();
  for (let step = 1; step <= 6; step += 1) await touch('touchMove', [x + (face[0] - x) * step / 6, y + (face[1] - y) * step / 6]);
  await touch('touchEnd');
  await p.waitForFunction(() => window.source.calls.length);
  assert.deepEqual((await calls(p)).map((call) => [call[0], call[1], call[4], call[5]]), [['move', 'Mill', BOB, null]]);
  // Held at the edge of the faces, the ones out of sight come in.
  await p.evaluate(() => { const strip = document.querySelector('.fst-faces'); strip.style.width = '150px'; strip.scrollLeft = 0; });
  const strip = await p.locator('.fst-faces').boundingBox(), free = await middle(p, '.fst-li[data-item]');
  await touch('touchStart', free);
  await p.locator('.lifted').waitFor();
  await touch('touchMove', [strip.x + strip.width - 6, strip.y + 20]);
  await p.waitForFunction(() => document.querySelector('.fst-faces').scrollLeft > 20);
  await touch('touchCancel');
  assert.deepEqual(p.problems, []);
});

test('it fits from 320 to 2000 px, in the dark, and says when there is nobody', async (t) => {
  for (const [width, range] of [[320, 'day'], [320, 'week'], [700, 'day'], [2000, 'week']]) {
    const p = await page(t, { width, range, dark: width === 2000 });
    assert.equal(await p.evaluate(() => { const root = document.querySelector('.fst'); return root.scrollWidth <= root.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), true, `${width} ${range}`);
    assert.deepEqual(p.problems, []);
  }
  const p = await page(t, { options: { empty: true } });
  assert.match(await p.locator('.fst-empty').innerText(), /Nobody to schedule yet/);
});
