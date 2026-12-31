// GP-784: the Timeline (public/libraries/schedule-views/jobs.js), with a made-up source, on a mouse and under a finger.
// docs/architecture/schedule-views.md, "Timeline". Run with CHROME_PATH set.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const LIB = new URL('../public/libraries/', import.meta.url);
let browser = null;
const chrome = async () => browser ||= await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--no-sandbox'] });
after(() => browser?.close());

/* A company with a schedule that saves: `calls` is what the view asked for, `ping()` says something changed. */
function installSource() {
  const V = window.FirstMateScheduleViews.days;
  window.makeSource = ({ count = 0, single = '' } = {}) => {
    const day = (key) => V.fromKey(key);
    const crew = (id, name) => ({ key: `resource_group:${id}`, kind: 'resource_group', id, name });
    const ann = crew('ann', 'Ann Crew'), bob = crew('bob', 'Bob Crew');
    const item = (fields) => ({ type: '', address: '', place: null, department_ids: [], all_day: true, parent_id: '', depends_on: [], assignees: [], equipment: [], color: '', icon: '', locked: false, done: false, cancelled: false, span: false, start: null, end: null, minutes: 1440, warnings: [], raw: {}, ...fields });
    let all = [
      item({ id: 'elm', kind: 'job', span: true, title: 'Elm roof', project_id: 'p1', project_title: '1 Elm St', start: day('2027-01-04'), end: day('2027-01-08'), assignees: [bob] }),
      item({ id: 'elm-tear', kind: 'job', title: 'Tear-off', project_id: 'p1', project_title: '1 Elm St', parent_id: 'elm', start: day('2027-01-04'), end: day('2027-01-06') }),
      item({ id: 'elm-roof', kind: 'job', title: 'Roofing', project_id: 'p1', project_title: '1 Elm St', parent_id: 'elm', start: day('2027-01-06'), end: day('2027-01-08'), depends_on: [{ id: 'elm-tear', type: 'finish_to_start' }] }),
      item({ id: 'elm-ship', kind: 'delivery', title: 'Shingles', project_id: 'p1', project_title: '1 Elm St', start: day('2027-01-03'), end: day('2027-01-04') }),
      item({ id: 'elm-clean', kind: 'job', title: 'Cleanup', project_id: 'p1', project_title: '1 Elm St' }),
      item({ id: 'oak', kind: 'job', title: 'Oak gutters', project_id: 'p2', project_title: '2 Oak St', start: day('2027-01-01'), end: day('2027-01-03'), assignees: [ann] }),
      item({ id: 'late', kind: 'job', title: 'Fir siding', project_id: 'p3', project_title: '3 Fir St', start: day('2026-12-21'), end: day('2026-12-24'), assignees: [ann] }),
      item({ id: 'late-trim', kind: 'job', title: 'Trim', project_id: 'p3', project_title: '3 Fir St' }),
      item({ id: 'pine', kind: 'job', span: true, title: 'Pine re-roof', project_id: 'p5', project_title: '5 Pine St, Agawam, MA', address: '5 Pine St, Agawam, MA 01001', start: day('2026-12-28'), end: day('2026-12-30'), assignees: [bob], done: true }),
      item({ id: 'lead', kind: 'visit', title: 'Estimate', project_id: 'p4', project_title: '4 Ash St', all_day: false, start: new Date('2027-01-05T15:00:00Z'), end: new Date('2027-01-05T16:00:00Z') })
    ];
    for (let i = 0; i < count; i += 1) {
      const start = V.addDays(day('2026-12-27'), i % 80);
      all.push(item({ id: `j${i}`, kind: 'job', title: `Job ${i}`, project_id: `q${i}`, project_title: `${i} Main St`, start, end: V.addDays(start, 2 + i % 4), assignees: [i % 2 ? ann : bob] }));
    }
    const listeners = new Set();
    const put = (id, patch) => { all = all.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)); };
    const calls = [];
    const follows = (id, range) => {
      const from = source.item(id), moves = [];
      const by = Math.round((range.end - from.end) / 86400000);
      if (by) all.filter((entry) => entry.depends_on.some((link) => link.id === id)).forEach((entry) => moves.push({ id: entry.id, start: V.addDays(entry.start, by), end: V.addDays(entry.end, by) }));
      return { moves, blocked: [] };
    };
    const source = {
      calls, single, picked: null, save: Promise.resolve(),
      canEdit: () => true,
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      ping: () => listeners.forEach((listener) => listener()),
      put,
      items: () => all.filter((entry) => entry.start && (!single || entry.project_id === single)),
      item: (id) => all.find((entry) => entry.id === id) || null,
      projectItems: (id) => all.filter((entry) => entry.project_id === id),
      project: (id) => ({ id, title: id, done: false, stage: id === 'p1' ? { id: 's1', label: 'Production', color: '#c00' } : { id: 's2', label: 'Sold', color: '' } }),
      lanes: () => [{ key: ann.key, kind: 'group', id: 'ann', name: 'Ann Crew', color: '#123456' }, { key: bob.key, kind: 'group', id: 'bob', name: 'Bob Crew' }],
      departments: () => [], typesShown: () => ({ sales: true, production: true, other: true }),
      daysOff: () => new Map([[ann.key, new Set(['2027-01-01'])]]),
      placing: () => source.picked, doubleBooked: () => new Set(), warnings: () => '', follows,
      actions: {
        async move(id, range) { const moves = follows(id, range).moves; calls.push(['move', id, V.dayKey(range.start), V.dayKey(range.end)]); await source.save; put(id, { start: range.start, end: range.end }); moves.forEach((move) => put(move.id, { start: move.start, end: move.end })); source.ping(); },
        async schedule(id, range) { calls.push(['schedule', id, V.dayKey(range.start)]); put(id, { start: range.start, end: range.end }); source.ping(); },
        async place(range) { calls.push(['place', V.dayKey(range.start)]); put('elm-clean', { start: range.start, end: range.end }); source.picked = null; source.ping(); },
        async finish(ids, on) { calls.push(['finish', ids, on]); ids.forEach((id) => put(id, { done: on, finished: on })); source.ping(); },
        async link(id, after, on) { calls.push(['link', id, after, on]); },
        open(id) { calls.push(['open', id]); }, openProject(id) { calls.push(['project', id]); }
      }
    };
    return source;
  };
}

async function timeline(t, { width = 1000, height = 500, touch = false, range = '2week', date = '2026-12-30', state = {}, count = 0, single = '', ctx = {} } = {}) {
  const context = await (await chrome()).newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, timezoneId: 'America/New_York', ...ctx });
  t.after(() => context.close());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(String(error)));
  await page.clock.setFixedTime(new Date('2026-12-30T17:00:00Z'));
  await page.route('http://localhost/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/libraries/')) return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body: readFileSync(new URL(path.slice(11), LIB)) });
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;font-family:sans-serif"><div id="host" style="height:${height}px"></div>` });
  });
  await page.goto('http://localhost/');
  for (const file of ['platform-scheduling/company-time.js', 'schedule-views/core.js']) await page.addScriptTag({ url: `/libraries/${file}` });
  await page.evaluate(installSource);
  await page.evaluate(async (options) => {
    window.FirstMateCompanyTime.setZoneForTests?.('America/New_York');
    await window.FirstMateScheduleViews.load('jobs');
    window.S = window.makeSource(options);
    window.changes = [];
    window.H = window.FirstMateScheduleViews.mount('jobs', document.getElementById('host'), { source: window.S, date: window.FirstMateScheduleViews.days.fromKey(options.date), range: options.range, state: options.state, onChange: (patch, how) => window.changes.push([Object.keys(patch).join(), how?.quiet === true]) });
  }, { count, single, date, range, state });
  await page.waitForTimeout(60);
  return page;
}
const names = (page) => page.locator('.tj-line.job .tj-title').allInnerTexts();
const calls = (page) => page.evaluate(() => window.S.calls.splice(0));
const dayWidth = (page) => page.evaluate(() => parseFloat(document.querySelector('.tj-canvas').style.getPropertyValue('--d')));
const spot = async (page, id, kind = 'part') => page.locator(`.tj-line.${kind} .tj-lane [data-item="${id}"]:not(.ghost)`).first().boundingBox();
async function drag(page, from, dx, dy = 0, during) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(from.x + dx * i / 6, from.y + dy * i / 6);
  await during?.();
  await page.mouse.up();
}

test('one row per job, a job whose crew is on the job itself included, and a visit alone is no job', async (t) => {
  const page = await timeline(t);
  assert.deepEqual(await names(page), ['2 Oak St', '1 Elm St', '3 Fir St', 'Pine re-roof'], 'the next to start first; what is over and not finished stays, at the end; a lead is no job');
  assert.match(await page.locator('.tj-line.job', { hasText: '1 Elm St' }).innerText(), /Bob Crew/);
  assert.equal(await page.locator('.tj-line.job', { hasText: '1 Elm St' }).locator('.tj-mark').count(), 1, 'the delivery is a mark on the same row');
  assert.equal(await page.locator('.tj-line.job', { hasText: '2 Oak St' }).locator('.tj-off').count(), 1, 'its crew is off that day');
  // Late is known: its last day has passed and a part has no date. A job nobody spoke about is only asked about.
  assert.match(await page.locator('.tj-line.job', { hasText: '3 Fir St' }).innerText(), /7 days late/);
  assert.match(await page.locator('.tj-line.job', { hasText: 'Pine re-roof' }).innerText(), /Ended yesterday/);
  assert.equal(await page.locator('.tj-tail').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('a job is called by its name, its place is the small line, and its colours are its stage\'s and its crew\'s', async (t) => {
  const page = await timeline(t);
  const pine = page.locator('.tj-line.job', { hasText: 'Pine re-roof' });
  assert.deepEqual([await pine.locator('.tj-title').innerText(), await pine.locator('.tj-sub').first().innerText()], ['Pine re-roof', 'Ended yesterday']);
  assert.equal(await page.evaluate(() => window.S.put('pine', { finished: true }) || window.S.ping() || document.querySelector('.tj-line[data-line="p:p5"] .tj-sub').textContent), '5 Pine St');
  const colour = (id) => page.locator(`.tj-lane [data-item="${id}"]`).first().evaluate((node) => node.style.getPropertyValue('--c'));
  assert.equal(await colour('elm'), '#c00', 'its stage has a colour');
  const oak = await colour('oak');
  assert.match(oak, /^#[0-9a-f]{6}$/, 'a stage without one is given one');
  assert.equal(await colour('late'), oak, 'the same for every job in that stage');
  await page.evaluate(() => { window.S.put('oak', { color: '#2563eb', raw: {} }); window.S.put('late', { color: '#0000ff', raw: { presentation: { color: '#0000ff' } } }); window.S.ping(); });
  assert.equal(await colour('oak'), oak, 'the colour every job of its kind has says less than its stage');
  assert.equal(await colour('late'), '#0000ff', 'one it was given itself says more');
  assert.equal(await page.locator('.tj-line.job', { hasText: '2 Oak St' }).locator('.tj-face').evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(18, 52, 86)', 'the crew\'s own');
});

test('one press finishes a job that is over, or gives it today; a part is ticked off in the open row', async (t) => {
  const page = await timeline(t, { state: { open: ['p:p1'] } });
  const row = (name) => page.locator('.tj-line.job', { hasText: name });
  await row('Pine re-roof').locator('[data-extend]').click();
  assert.deepEqual(await calls(page), [['move', 'pine', '2026-12-28', '2026-12-31']]);
  await page.waitForTimeout(300);
  assert.equal(await row('Pine re-roof').locator('.tj-answer').count(), 0);
  await row('3 Fir St').locator('[data-finish]').click();
  assert.deepEqual(await calls(page), [['finish', ['late'], true]]);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.tj-tail').count(), 0);
  const tick = page.locator('[data-tick="elm-tear"]');
  await tick.click();
  assert.deepEqual(await calls(page), [['finish', ['elm-tear'], true]]);
  assert.equal(await tick.getAttribute('aria-pressed'), 'true');
  assert.equal(await row('1 Elm St').locator('.tj-part').evaluate((node) => node.style.width), '40%', 'two of its five days');
  await tick.click();
  assert.deepEqual(await calls(page), [['finish', ['elm-tear'], false]]);
  // Without a right to change the schedule nothing is asked.
  await page.evaluate(() => { window.S.canEdit = () => false; window.S.put('oak', { title: 'x' }); window.S.put('pine', { end: window.FirstMateScheduleViews.days.fromKey('2026-12-30') }); window.S.ping(); });
  assert.equal(await page.locator('.tj-answer, .tj-tick').count(), 0);
});

test('finished is what a person said, not that the time is over', async (t) => {
  const page = await timeline(t);
  await page.addScriptTag({ url: '/libraries/platform-scheduling/platform-scheduling.js' });
  assert.deepEqual(await page.evaluate(() => {
    const Scheduling = window.PlatformScheduling, over = { start_at: '2026-12-27T05:00:00Z', end_at: '2026-12-29T05:00:00Z' }, stamped = { ...over, completed_emitted_at: '2026-12-29T05:03:00Z' };
    const said = [{ ...stamped, status: 'completed' }, { ...stamped, ...Scheduling.eventFinishedFields(true) }, { ...stamped, ...Scheduling.eventFinishedFields(false) },
      { ...stamped, end_at: '2027-01-02T05:00:00Z', status: 'scheduled' }, { ...over, status: 'in_progress' }, { ...over, status: 'completed', visit_state: { completed_at: '2026-12-28T20:00:00Z' } }];
    return said.map(Scheduling.eventFinished);
  }), [null, true, false, null, null, true], 'by the platform; by a person; not after all; given more days; under way; by its crew');
});

test('few jobs share the height there is, and opening one resizes none', async (t) => {
  const page = await timeline(t, { height: 700 });
  const heights = () => page.locator('.tj-line.job').evaluateAll((list) => list.map((node) => node.offsetHeight));
  const before = await heights();
  assert.ok(before.every((height) => height > 60), String(before));
  await page.locator('.tj-name', { hasText: '1 Elm St' }).click();
  await page.waitForTimeout(300);
  assert.deepEqual(await heights(), before);
  const many = await timeline(t, { height: 700, count: 60 });
  assert.equal(await many.locator('.tj-line.job').first().evaluate((node) => node.offsetHeight), 46);
  // The page holds the rows in the order they are seen.
  const order = await many.evaluate(async () => { document.querySelector('.tj-scroll').scrollTop = 900; await new Promise((done) => setTimeout(done, 400)); document.querySelector('.tj-scroll').scrollTop = 500; await new Promise((done) => setTimeout(done, 400)); return [...document.querySelectorAll('.tj-line')].map((node) => parseFloat(node.style.top)); });
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('a row opens into its parts, and the view remembers it', async (t) => {
  const page = await timeline(t);
  await page.locator('.tj-name', { hasText: '1 Elm St' }).click();
  await page.waitForTimeout(300);
  assert.deepEqual(await page.locator('.tj-line.part .tj-title').allInnerTexts(), ['Shingles', 'Tear-off', 'Roofing', 'Cleanup']);
  assert.deepEqual(await page.evaluate(() => window.H.state.open), ['p:p1']);
  assert.equal(await page.locator('.tj-link').count(), 1);
  await page.locator('.tj-name', { hasText: '1 Elm St' }).click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.tj-line.part').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.H.state.open), []);
});

test('dragging moves a part, shows what will follow, and Escape puts it back', async (t) => {
  const page = await timeline(t, { state: { open: ['p:p1'] } });
  const d = await dayWidth(page), box = await spot(page, 'elm-tear'), grab = { x: box.x + 30, y: box.y + 10 };
  await drag(page, grab, d * 2, 0, async () => {
    assert.equal(await page.locator('.tj-line.part [data-key="ghost:elm-roof"]').count(), 1);
    assert.equal(await page.locator('.tj-held').innerText(), 'Jan 6 - Jan 7');
    await page.keyboard.press('Escape');
  });
  await page.waitForTimeout(300);
  assert.deepEqual(await calls(page), []);
  assert.equal(Math.round((await spot(page, 'elm-tear')).x), Math.round(box.x));
  // Data that arrives while it is held neither drops it nor moves it.
  await drag(page, grab, d * 2, 0, async () => {
    await page.evaluate(() => { window.S.put('oak', { title: 'Oak gutters, again' }); window.S.ping(); });
    assert.equal(await page.locator('.tj-bar.held').count() > 0, true);
  });
  await page.waitForTimeout(350);
  assert.deepEqual(await calls(page), [['move', 'elm-tear', '2027-01-06', '2027-01-08']]);
  assert.equal(Math.round((await spot(page, 'elm-tear')).x - box.x), Math.round(d * 2));
  assert.equal(await page.locator('.ghost').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('a bar\'s end changes its days; past the end is where a link starts; a tap on a link removes it', async (t) => {
  const page = await timeline(t, { state: { open: ['p:p1'] } });
  const d = await dayWidth(page), roof = await spot(page, 'elm-roof');
  await drag(page, { x: roof.x + roof.width - 3, y: roof.y + 10 }, d);
  await page.waitForTimeout(300);
  assert.deepEqual(await calls(page), [['move', 'elm-roof', '2027-01-06', '2027-01-09']]);
  const now = await spot(page, 'elm-roof'), clean = await spot(page, 'elm-ship');
  await page.mouse.move(now.x + 20, now.y + 10);
  await drag(page, { x: now.x + now.width + 9, y: now.y + 11 }, clean.x + 10 - (now.x + now.width + 9), clean.y - now.y);
  assert.deepEqual(await calls(page), [['link', 'elm-ship', 'elm-roof', true]]);
  await page.locator('.tj-link').first().dispatchEvent('click');
  assert.deepEqual(await calls(page), [['link', 'elm-roof', 'elm-tear', false]]);
});

test('a part with no date is dragged onto a day; a press opens an item', async (t) => {
  const page = await timeline(t, { state: { open: ['p:p1'] } });
  const chip = await page.locator('.tj-wait').boundingBox(), d = await dayWidth(page);
  const start = await page.evaluate(() => document.querySelector('.tj-lane').getBoundingClientRect().left + 0);
  await drag(page, { x: chip.x + 10, y: chip.y + 8 }, d * 3);
  await page.waitForTimeout(300);
  assert.deepEqual(await calls(page), [['schedule', 'elm-clean', '2026-12-30']], `lane from ${start}`);
  await page.locator('.tj-line.part .tj-lane [data-item="elm-tear"]').click();
  assert.deepEqual(await calls(page), [['open', 'elm-tear']]);
});

test('work picked in the column lands on a day with a press, and is dropped where it is let go', async (t) => {
  const page = await timeline(t);
  await page.evaluate(() => { window.S.picked = { label: 'Cleanup', days: 2 }; });
  const box = await page.locator('.tj-scroll').boundingBox(), d = await dayWidth(page), left = box.x + await page.evaluate(() => parseFloat(document.querySelector('.tj-canvas').style.getPropertyValue('--name')));
  await page.mouse.move(left + d * 4.5, box.y + 300);
  assert.equal(await page.locator('.tj-landing.on').count(), 1);
  assert.equal(await page.locator('.tj-held').innerText(), 'Dec 31 - Jan 1');
  await page.mouse.click(left + d * 4.5, box.y + 300);
  assert.deepEqual(await calls(page), [['place', '2026-12-31']]);
  assert.equal(await page.evaluate(({ x, y }) => { const spot = window.H.target({ x, y }, { label: 'Cleanup' }); return window.FirstMateScheduleViews.days.dayKey(spot.start); }, { x: left + d * 1.5, y: box.y + 200 }), '2026-12-28');
  assert.equal(await page.evaluate(({ x, y }) => window.H.target({ x, y }, {}), { x: box.x + 20, y: box.y + 200 }), null, 'the names are no day');
});

test('Today, the ranges and the days on the header after a scroll', async (t) => {
  const page = await timeline(t);
  assert.equal(await page.evaluate(() => window.H.title()), 'Dec 27, 2026 - Jan 9, 2027');
  await page.locator('.tj-scroll').evaluate((node) => node.scrollBy(node.clientWidth * 3, 0));
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.changes.pop()), ['date', true], 'a scroll is no step for Back');
  assert.notEqual(await page.evaluate(() => window.H.title()), 'Dec 27, 2026 - Jan 9, 2027');
  await page.evaluate(() => window.H.set({ date: window.FirstMateScheduleViews.days.fromKey('2026-12-30'), range: '6week' }));
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.H.title()), 'Dec 27, 2026 - Feb 6, 2027');
  await page.evaluate(() => window.H.set({ date: window.H.step(1) }));
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.H.title()), 'Feb 7 - Mar 20, 2027');
  await page.evaluate(() => window.H.set({ date: window.FirstMateScheduleViews.days.fromKey('2026-12-30') }));
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.tj-line.job', { hasText: '1 Elm St' }).count(), 1);
});

test('sorted and grouped from the header\'s menu', async (t) => {
  const page = await timeline(t, { range: '6week', date: '2026-12-22' });
  const pick = (label) => page.evaluate((name) => { window.H.header().options.flatMap((section) => section.items).find((item) => item.label === name).run(); }, label);
  assert.deepEqual(await page.evaluate(() => window.H.header().options.map((section) => section.title)), ['Sort', 'Group']);
  await pick('Latest finish');
  assert.deepEqual(await names(page).then((list) => list.slice(0, 1)), ['1 Elm St']);
  await pick('Stage');
  await page.waitForTimeout(300);
  assert.deepEqual((await page.locator('.tj-group').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')), ['Production 1', 'Sold 3']);
});

test('five hundred jobs: only the rows on screen are in the page, and nothing new draws nothing', async (t) => {
  const page = await timeline(t, { count: 500, range: 'quarter', width: 390, height: 760, touch: true });
  assert.ok(await page.locator('.tj-line').count() < 40, 'rows drawn');
  await page.locator('.tj-scroll').evaluate((node) => { node.scrollTop = 6000; });
  await page.waitForTimeout(300);
  assert.ok(await page.locator('.tj-line').count() < 40);
  assert.equal(await page.evaluate(async () => {
    let changes = 0;
    new MutationObserver((list) => { changes += list.length; }).observe(document.querySelector('.tj-canvas'), { subtree: true, childList: true, attributes: true, characterData: true });
    window.S.ping();
    await new Promise((resolve) => setTimeout(resolve, 60));
    return changes;
  }), 0);
});

test('a host that patches its own element keeps the view', async (t) => {
  const page = await timeline(t);
  assert.equal(await page.evaluate(() => document.getElementById('host').className), '');
  assert.equal(await page.locator('#host > .fsv.fsv-jobs').count(), 1);
  assert.ok((await page.locator('.tj-scroll').boundingBox()).height > 480);
});

test('one project: its parts are open and its weekends are Saturdays and Sundays', async (t) => {
  const page = await timeline(t, { single: 'p1', date: '2027-01-01' });
  assert.deepEqual(await page.locator('.tj-line.part .tj-title').allInnerTexts(), ['Shingles', 'Tear-off', 'Roofing', 'Cleanup']);
  assert.equal(await page.evaluate(() => window.H.header().options.length), 0);
  assert.equal(await page.evaluate(() => (Number(document.querySelector('.tj-canvas').style.getPropertyValue('--from')) + 4) % 7), 0, 'the shading starts on a Sunday');
  assert.equal(await page.evaluate(() => window.H.title()), 'Jan 1 - Jan 14, 2027');
});

test('a finger scrolls both ways and drags after a hold', async (t) => {
  const page = await timeline(t, { count: 60, width: 390, height: 700, touch: true, state: { open: ['p:p1'] } });
  const cdp = await page.context().newCDPSession(page);
  const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const swipe = async (x, y, dx, dy, hold = 0) => {
    await send('touchStart', x, y);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= 10; i += 1) { await send('touchMove', x + dx * i / 10, y + dy * i / 10); await page.waitForTimeout(12); }
    await send('touchEnd');
    await page.waitForTimeout(500);
  };
  const at = () => page.locator('.tj-scroll').evaluate((node) => [node.scrollLeft, node.scrollTop]);
  const start = await at();
  await swipe(300, 500, -120, 0);
  const across = await at();
  assert.ok(across[0] > start[0] + 60, `across ${start} ${across}`);
  await swipe(200, 600, 0, -200);
  assert.ok((await at())[1] > across[1] + 100);
  await swipe(200, 200, 0, 400);
  await page.evaluate(() => window.H.set({ date: window.FirstMateScheduleViews.days.fromKey('2027-01-03') }));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.H.reveal('elm-tear'));
  await page.waitForTimeout(900);
  const d = await dayWidth(page), bar = await spot(page, 'elm-tear');
  await swipe(bar.x + 12, bar.y + 10, d * 2, 0);
  assert.deepEqual(await calls(page), [], 'a quick swipe over a bar scrolls');
  const held = await spot(page, 'elm-tear');
  await swipe(held.x + 12, held.y + 10, d, 0, 420);
  assert.deepEqual(await calls(page), [['move', 'elm-tear', '2027-01-05', '2027-01-07']]);
  // Over six weeks a bar is a few pixels: a finger on it is still on it, not on the tick, and moves it whole.
  await page.evaluate(() => window.H.set({ range: '6week' }));
  await page.waitForTimeout(600);
  const small = await spot(page, 'elm-tear'), narrow = await dayWidth(page);
  await swipe(small.x + small.width / 2, small.y + 10, narrow * 3, 0, 420);
  assert.deepEqual(await calls(page), [['move', 'elm-tear', '2027-01-08', '2027-01-10']]);
  const ticks = await page.locator('.tj-tick').evaluateAll((list) => list.map((node) => Math.round(innerWidth - node.getBoundingClientRect().right)));
  assert.ok(ticks.length && ticks.every((gap) => gap === 10), String(ticks));
  assert.deepEqual(page.errors, []);
});

test('at 320 pixels, under reduced motion, nothing is wider than the view and nothing moves by itself', async (t) => {
  const page = await timeline(t, { width: 320, state: { open: ['p:p1'] }, ctx: { reducedMotion: 'reduce' } });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.evaluate(() => document.querySelector('.fsv-jobs').classList.contains('over')), true);
  await page.locator('.tj-name', { hasText: '1 Elm St' }).click();
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await page.locator('.tj-line.part').count(), 0);
});
