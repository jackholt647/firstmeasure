// The forecast pieces, their settings page and their widget (docs/architecture/weather.md, "Forecast pieces", "Work limits").
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DAYS, ORG, box, date, launch, openPage } from './helpers/weather-forecast.mjs';

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });
const opened = async (options, run) => { const app = await openPage(browser, options); try { await run(app); assert.deepEqual(app.errors, []); } finally { await app.close(); } };
const draw = async (page, id, width, piece, value, options = {}) => {
  await box(page, id, width);
  await page.evaluate(([id, piece, value, options]) => { (window.views ||= {})[id] = window.FirstMateWeather[piece](document.getElementById(id), value, options); }, [id, piece, value, options]);
};
/** What of a piece a person can see: the text of each part that is inside its box. */
const seen = (page, id) => page.evaluate((id) => {
  const host = document.getElementById(id), frame = host.firstElementChild.getBoundingClientRect(), found = [];
  for (const one of host.querySelectorAll('.fmf-label,.fmf-high,.fmf-temps b,.fmf-temps small,.fmf-fact,.fmf-mark>i,.fmf-mark>span,.fmf-dot,.fmf-more')) {
    const at = one.getBoundingClientRect(), line = one.closest('.fmf-facts')?.getBoundingClientRect();
    if (line && at.top >= line.bottom - 1) continue;
    if (!at.width || at.bottom <= frame.top || at.top >= frame.bottom - 1) continue;
    found.push({ kind: one.className.split(' ')[0] || one.tagName.toLowerCase(), text: one.textContent, cut: at.right > frame.right + 0.6 });
  }
  return found;
}, id);
const styled = (page) => page.waitForFunction(() => [...document.styleSheets].some((sheet) => /forecast\.css/.test(sheet.href || '')) && getComputedStyle(document.querySelector('.fmf')).boxSizing === 'border-box');

test('a day fits any width: nothing is cut, and the mark of a reached limit is always there', () => opened({}, async ({ page }) => {
  const widths = [24, 40, 60, 84, 100, 130, 160, 190, 230, 260, 320, 430, 600];
  for (const width of widths) { await draw(page, `row-${width}`, width, 'day', DAYS[3], { density: 'row', label: 'Tue 5' }); await draw(page, `chip-${width}`, width, 'day', DAYS[3], { density: 'chip' }); await draw(page, `full-${width}`, Math.max(180, width), 'day', DAYS[0], { density: 'full', timeZone: 'UTC' }); }
  await styled(page);
  await page.waitForTimeout(300);
  for (const width of widths) for (const density of ['row', 'chip']) {
    const parts = await seen(page, `${density}-${width}`), name = `${density} at ${width}`;
    assert.deepEqual(parts.filter((one) => one.cut), [], name);
    assert.ok(parts.some((one) => one.kind === 'fmf-dot' || one.kind === 'fa-solid'), `${name} has the mark`);
    assert.equal(await page.locator(`#${density}-${width} svg.fmf-glyph`).isVisible(), true, name);
    assert.ok(await page.evaluate((id) => { const host = document.getElementById(id); return host.scrollWidth <= host.clientWidth + 1; }, `${density}-${width}`), `${name} stays in its box`);
  }
  for (const width of widths) assert.ok(await page.evaluate((id) => { const host = document.getElementById(id); return host.scrollWidth <= host.clientWidth + 1; }, `full-${width}`), `full at ${Math.max(180, width)} stays in its box`);
  assert.deepEqual((await seen(page, 'chip-600')).map((one) => one.text).filter(Boolean), ['73°', '64%']);
  assert.deepEqual((await seen(page, 'row-600')).map((one) => one.text).filter(Boolean), ['Tue 5', '73°', '54°', 'Rain 64% · Gusts 38 mph', '84%'], 'what the mark says is not said twice');
  assert.deepEqual((await seen(page, 'row-24')).map((one) => one.kind), ['fmf-dot']);
}));

test('the small sizes say the rest in a tooltip, and a day can be read without seeing it', () => opened({}, async ({ page }) => {
  await draw(page, 'icon', 0, 'day', DAYS[0], { density: 'icon', timeZone: 'UTC', attribution: 'Forecast: MET Norway (CC BY 4.0)' });
  await styled(page);
  const icon = page.locator('#icon .fmf-day'), size = await icon.locator('svg').boundingBox();
  assert.deepEqual([size.width, size.height], [16, 16]);
  assert.equal(await icon.getAttribute('data-fm-tooltip'), ['Sat, Jan 2 · Rain', 'High 71° · Low 49°', 'Rain 70%, 0.42 in', 'Gusts 21 mph', 'Night 40%', '⚠ Rain 70%', '⚠ Wind Advisory until Sun, 6 PM', 'Forecast: MET Norway (CC BY 4.0)'].join('\n'));
  assert.equal(await icon.getAttribute('role'), 'img');
  assert.match(await icon.getAttribute('aria-label'), /^Sat, Jan 2 · Rain, High 71° · Low 49°, Rain 70%/);
}));

test('a person who uses metric reads metric, the reasons too', () => opened({ metric: true }, async ({ page }) => {
  await draw(page, 'row', 600, 'day', DAYS[3], { density: 'row' });
  await draw(page, 'cold', 600, 'day', DAYS[5], { density: 'row' });
  await draw(page, 'dry', 600, 'day', DAYS[6], { density: 'row' });
  const text = async (id) => (await seen(page, id)).map((one) => one.text).filter(Boolean);
  assert.deepEqual(await text('row'), ['23°', '12°', 'Rain 64% · Gusts 61 km/h', '84%']);
  assert.deepEqual(await text('cold'), ['-1°', '-7°', 'High -1°', '80%']);
  assert.deepEqual(await text('dry'), ['16°', '10°', '3 mm', '35%', '39 km/h']);
}));

test('no forecast draws nothing, and a limit nobody knows how to word keeps the words it came with', () => opened({}, async ({ page }) => {
  for (const density of ['icon', 'chip', 'row', 'full']) { await draw(page, density, 300, 'day', null, { density }); assert.equal(await page.evaluate((id) => document.getElementById(id).offsetHeight, density), 0, density); }
  await draw(page, 'list', 300, 'days', []);
  await draw(page, 'week', 300, 'week', []);
  assert.equal(await page.evaluate(() => document.getElementById('list').offsetHeight + document.getElementById('week').offsetHeight), 0);
  assert.equal(await page.evaluate(() => document.body.innerText.trim()), '');
  // The day comes, and goes: the same element all along.
  await page.evaluate((day) => { window.kept = window.views.row.element; window.views.row.update(day); }, { ...DAYS[2], high_f: null, low_f: null, gust_mph: null, rain_chance: null, rain_in: null, limits: [{ id: 'dust', reason: 'Dust', metric: 'dust', value: 3 }] });
  await styled(page);
  assert.deepEqual((await seen(page, 'row')).map((one) => one.text).filter(Boolean), ['Dust'], 'a value nobody gave is not a dash');
  await page.evaluate(() => window.views.row.update(null));
  assert.equal(await page.evaluate(() => window.kept === document.querySelector('#row>*') && document.getElementById('row').offsetHeight), 0);
}));

test('only what changed is drawn again', () => opened({}, async ({ page }) => {
  await draw(page, 'row', 600, 'day', DAYS[2], { density: 'row' });
  await styled(page);
  const after = await page.evaluate((day) => {
    const root = window.views.row.element, temps = root.querySelector('.fmf-temps b'), sky = root.querySelector('svg'), seen = [];
    new MutationObserver((list) => seen.push(...list)).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window.views.row.update(JSON.parse(JSON.stringify(day)));
    return new Promise((done) => setTimeout(() => { const quiet = seen.length; window.views.row.update({ ...day, high_f: 80 }); done([quiet, sky === root.querySelector('svg'), temps !== root.querySelector('.fmf-temps b'), root.querySelector('.fmf-temps').classList.contains('is-in')]); }));
  }, DAYS[2]);
  assert.deepEqual(after, [0, true, true, true]);
}));

test('the week stands under the calendar\'s own columns, each saying as much as the next', () => opened({}, async ({ page }) => {
  const dates = DAYS.map((one) => one.date), some = DAYS.filter((_, index) => index !== 2);
  for (const width of [1100, 640, 340]) await draw(page, `week-${width}`, width, 'week', some, { dates });
  await styled(page);
  const cells = await page.locator('#week-1100 .fmf-cell').evaluateAll((all) => all.map((cell) => [cell.dataset.date, Math.round(cell.getBoundingClientRect().width), cell.innerText.trim() !== '']));
  assert.deepEqual(cells.map(([day]) => day), dates);
  assert.equal(new Set(cells.map(([, width]) => width)).size, 1);
  assert.deepEqual(cells.map(([,, full]) => full), [true, true, false, true, true, true, true]);
  for (const [width, high, rain] of [[1100, 6, 5], [640, 6, 0], [340, 0, 0]]) {
    const shown = async (part) => page.locator(`#week-${width} .fmf-${part}`).evaluateAll((all) => all.filter((one) => one.offsetWidth && one.offsetTop - one.parentElement.offsetTop < 11).length);
    assert.deepEqual([await shown('high'), await shown('rain')], [high, rain], `at ${width}`);
  }
}));

test('the days open into their hours, one at a time, and the hours are read under the pointer and by key', () => opened({}, async ({ page }) => {
  await draw(page, 'days', 520, 'days', DAYS, { timeZone: 'UTC', attribution: 'Forecast: MET Norway (CC BY 4.0)' });
  await styled(page);
  const press = (index) => page.locator('#days .fmf-press').nth(index), open = () => page.locator('#days .fmf-fold.is-open').count();
  assert.equal(await page.locator('#days .fmf-item').count(), 7);
  assert.equal(await press(2).isDisabled(), true, 'a day without hours opens into nothing');
  assert.equal(await open(), 0);
  await press(0).click();
  await page.waitForFunction(() => document.querySelector('#days .fmf-fold').offsetHeight > 120);
  assert.equal(await press(0).getAttribute('aria-expanded'), 'true');
  await page.locator('#days').getByText('Wind Advisory').waitFor();
  assert.equal(await page.locator('#days .fmf-credit').count(), 1, 'whose forecast it is, once');
  const chart = page.locator('#days .fmf-chart').first(), at = await chart.boundingBox();
  await page.mouse.move(at.x + at.width * (14.5 / 24), at.y + 40);
  const read = chart.locator('.fmf-read');
  await read.waitFor();
  assert.deepEqual((await read.innerText()).split(/\s*\n\s*/).join(' ').replace(/ /g, ' ').trim(), '2 PM 71° 70% 17 mph');
  await page.mouse.move(at.x + at.width - 2, at.y + 40);
  const edge = await read.boundingBox();
  assert.ok(edge.x + edge.width <= at.x + at.width + 1, 'the last hour is read inside the piece');
  await page.mouse.move(2, 2);
  await read.waitFor({ state: 'hidden' });
  await chart.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.match(await read.innerText(), /^1\sAM/);
  await press(1).click();
  assert.equal(await open(), 1);
  await press(1).click();
  assert.equal(await open(), 0);
}));

test('the hours keep each their own scale, and hours gone by are quiet', () => opened({}, async ({ page }) => {
  await draw(page, 'full', 480, 'day', DAYS[0], { density: 'full', timeZone: 'UTC' });
  await draw(page, 'dry', 480, 'day', DAYS[1], { density: 'full', timeZone: 'UTC' });
  await styled(page);
  await page.waitForTimeout(600);
  assert.equal(await page.locator('#full .fmf-rains i').count(), 24);
  assert.equal(await page.locator('#dry .fmf-rains').count(), 0, 'a dry day has no empty plot');
  const boxes = await page.evaluate(() => ['.fmf-plot', '.fmf-rains'].map((name) => { const at = document.querySelector(`#full ${name}`).getBoundingClientRect(); return [at.top, at.bottom]; }));
  assert.ok(boxes[0][1] <= boxes[1][0], 'temperature and rain are two plots');
  assert.equal(await page.locator('#full .fmf-chart').evaluate((one) => Math.round(parseFloat(one.style.getPropertyValue('--past')))), 42);
  assert.deepEqual(await page.locator('#full .fmf-axis s').allInnerTexts().then((all) => all.map((one) => one.replace(/\s/g, ' '))), ['6 AM', '12 PM', '6 PM']);
}));

test('dark and light take the portal\'s colours; nothing moves until pointed at, and never for who asked for stillness', async () => {
  const look = (page) => page.evaluate(() => { const style = (name) => getComputedStyle(document.querySelector(name)); return { text: style('#row .fmf-temps b').color, mark: style('#row .fmf-mark').color, moving: style('#row .fmf-fall>*').animationName }; });
  const seen = {};
  for (const dark of [false, true]) await opened({ dark }, async ({ page }) => {
    await draw(page, 'row', 500, 'day', DAYS[3], { density: 'row' });
    await styled(page);
    seen[dark] = await look(page);
    assert.equal(seen[dark].moving, 'none');
    await page.hover('#row .fmf-day');
    assert.equal((await look(page)).moving, 'fmf-fall');
  });
  assert.notEqual(seen[false].text, seen[true].text);
  assert.deepEqual([seen[false].mark, seen[true].mark], ['rgb(181, 71, 8)', 'rgb(253, 176, 34)']);
  await opened({ reduced: true }, async ({ page }) => { await draw(page, 'row', 500, 'day', DAYS[3], { density: 'row' }); await styled(page); await page.hover('#row .fmf-day'); assert.equal((await look(page)).moving, 'none'); });
});

const SETTINGS = ['platform-weather/weather.js', 'platform-weather/forecast.js', 'settings-kit/kit.js', 'platform-weather/settings.js'];
async function settings(page){
  await page.evaluate((org) => {
    const host = document.createElement('div'); host.id = 'settings'; host.style.height = '560px'; document.body.append(host);
    const S = window.FirstMateSettingsKit.create({ id: 'scheduling', title: 'Scheduling', icon: 'fa-calendar' });
    S.define({ id: 'other', icon: 'fa-sliders', title: () => 'Booking rules', draw: () => '<p>Other</p>' });
    window.FirstMateWeather.settingsPage(S);
    window.settings = S.mount(host, { orgId: org });
  }, ORG);
  return page.evaluate(() => window.settings.pages().map((one) => one.id));
}
const go = async (page) => { await page.evaluate(() => window.settings.go('weather')); await page.locator('[data-limit="rain"]').waitFor(); };
const field = (page, path) => page.locator(`[data-path="${path}"]`);
const until = async (check) => { for (let turn = 0; turn < 60; turn += 1) { if (check()) return; await new Promise((done) => setTimeout(done, 50)); } assert.ok(check()); };

test('a limit is changed in place and saves itself; one press goes back to FirstMate\'s', async () => {
  for (const size of [[1100, 900], [390, 844]]) await opened({ size, scripts: SETTINGS }, async ({ page, state }) => {
    assert.deepEqual(await settings(page), ['other', 'weather']);
    await go(page);
    const reset = page.locator('[data-act="weather-reset"]');
    assert.equal(await reset.isVisible(), false, 'nothing to put back');
    const rows = await page.locator('[data-limit]').evaluateAll((all) => all.map((row) => row.offsetHeight));
    assert.ok(rows.every((height) => height < 62), `one line a limit at ${size[0]}: ${rows}`);
    await field(page, 'wind.value').fill('25');
    await until(() => state.saved.length === 1);
    assert.deepEqual(state.saved[0], { limits: { wind: { value: 25 } } });
    assert.equal(await page.evaluate(() => window.lastAction), 'weather.work_limits.save');
    await reset.waitFor();
    await page.locator('[data-limit="cold"] .fmst-switch').click();
    await until(() => state.saved.length === 2);
    assert.deepEqual(state.saved[1], { limits: { cold: { on: false } } });
    await field(page, 'cold.value').waitFor({ state: 'hidden' });
    await field(page, 'rain.value').fill('400');
    await field(page, 'rain.value').blur();
    await page.waitForTimeout(900);
    assert.equal(state.saved.length, 2, 'a chance of 400 % is not saved');
    await field(page, 'rain.value').fill('50');
    await reset.click();
    await until(() => state.saved.some((one) => one.reset));
    await page.waitForFunction(() => document.querySelector('[data-path="wind.value"]')?.value === '30' && document.querySelector('[data-path="cold.on"]')?.checked);
    assert.equal(await reset.isVisible(), false);
  });
});

test('limits are read and typed in the person\'s units, and rounding is never saved as a change', () => opened({ metric: true, scripts: SETTINGS }, async ({ page, state }) => {
  await settings(page);
  await go(page);
  assert.deepEqual(await page.locator('[data-limit] input[type="number"]').evaluateAll((all) => all.map((one) => one.value)), ['50', '48', '4', '38']);
  await field(page, 'cold.value').fill('0');
  await until(() => state.saved.length === 1);
  assert.deepEqual(state.saved[0], { limits: { cold: { value: 32 } } });
  await field(page, 'cold.value').fill('4');
  await until(() => state.saved.length === 2);
  assert.deepEqual(state.saved[1], { limits: { cold: { value: 40 } } }, 'the number FirstMate gives is FirstMate\'s limit again');
}));

test('a save that is refused says so and is tried again', () => opened({ scripts: SETTINGS }, async ({ page, state }) => {
  await settings(page);
  await go(page);
  state.fail = 'The settings could not be saved.';
  await field(page, 'heat.value').fill('95');
  await page.locator('.fmst-said.failed').getByText('The settings could not be saved.').waitFor();
  assert.equal(await field(page, 'heat.value').inputValue(), '95');
  state.fail = '';
  await page.locator('[data-again]').click();
  await page.locator('.fmst-said.saved').waitFor();
  assert.deepEqual(state.saved.at(-1), { limits: { heat: { value: 95 } } });
}));

test('off means gone, and only who may change the company\'s settings has the page', async () => {
  await opened({ on: false, scripts: SETTINGS }, async ({ page }) => assert.deepEqual(await settings(page), ['other']));
  await opened({ can: false, scripts: SETTINGS }, async ({ page }) => assert.deepEqual(await settings(page), ['other']));
  await opened({ on: false, scripts: ['platform-widgets/runtime.js'] }, async ({ page, asked }) => {
    await box(page, 'widget', 400);
    assert.equal(await page.evaluate(async () => (await window.FirstMateWidgets.list()).some((one) => one.id === 'weather.forecast')), false, 'nobody is offered it');
    await page.evaluate(async (org) => { window.widget = window.FirstMateWidgets.mount(document.getElementById('widget'), { id: 'weather.forecast', version: '1', target: { scope: 'project', organizationId: org, projectId: 'p1' } }, { surface: 'dashboard' }); await window.widget.ready; }, ORG);
    assert.equal(await page.locator('#widget').innerText(), '', 'one put on a dashboard before shows nothing');
    assert.deepEqual(asked, []);
  });
});

test('the widget shows the days at its project or place, reads once, and moves with its configuration', () => opened({ scripts: ['platform-widgets/runtime.js'] }, async ({ page, asked, files }) => {
  await box(page, 'widget', 420);
  assert.equal(await page.evaluate(async () => (await window.FirstMateWidgets.list()).some((one) => one.id === 'weather.forecast')), true);
  assert.equal(files.some((file) => file.includes('platform-weather')), false, 'the pieces wait for the first widget');
  await page.evaluate(async (org) => { window.widget = window.FirstMateWidgets.mount(document.getElementById('widget'), { id: 'weather.forecast', version: '1', target: { scope: 'project', organizationId: org, projectId: 'p1' } }, { surface: 'project' }); await window.widget.ready; }, ORG);
  assert.equal(await page.locator('#widget .fmf-item').count(), 7);
  assert.deepEqual(asked[0], { places: [{ id: 'place', project_id: 'p1' }], from: date(-1), until: date(6) });
  await page.locator('#widget .fmf-press').first().click();
  await page.evaluate(() => window.widget.refresh());
  assert.equal(asked.length, 1, 'the same question again is the answer that is there');
  assert.equal(await page.locator('#widget .fmf-fold.is-open').count(), 1, 'a refresh leaves what is open');
  assert.equal(await page.evaluate(() => window.widget.serialize().state.open), date(0));
  await page.evaluate(() => window.widget.configure({ lat: 48.86, lng: 2.35, label: 'Paris', days: 3 }, { inPlace: true }));
  await page.locator('#widget').getByText('Paris').waitFor();
  assert.deepEqual(asked[1], { places: [{ id: 'place', lat: 48.86, lng: 2.35 }], from: date(-1), until: date(2) });
}));

test('an answer still being read is asked for again, a whole one is kept', () => opened({ answer: (body, turn) => ({ updated_at: '', attribution: '', ...(turn === 1 ? { partial: true } : {}), places: body.places.map(({ id }) => ({ id, time_zone: 'UTC', days: turn === 1 ? [] : DAYS })) }) }, async ({ page, asked }) => {
  const read = () => page.evaluate(async (org) => (await window.FirstMateWeather.forecast(org, { places: [{ id: 'a', lat: 1, lng: 2 }] })).places[0].days.length, ORG);
  assert.deepEqual([await read(), await read(), await read()], [0, 7, 7]);
  assert.equal(asked.length, 2);
}));
