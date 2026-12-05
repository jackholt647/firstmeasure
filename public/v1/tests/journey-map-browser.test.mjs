import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { trackingDay } from './fixtures/tracking-day.mjs';

// The Payroll › Timesheets journey map (libraries/apps/payroll/journey-map.js) drawing the seeded tracking day
// (fixtures/tracking-day.mjs) on a stand-in Google Maps that records what was drawn: tracks by segment method,
// gaps, geofences, stops, stacked people during a replay, permission states, filters, group colours, and the empty
// and switched-off states, at desktop width and at 390px. Screenshots go to output/journey-map/.
const libraries = new URL('../../libraries/', import.meta.url);
const shots = new URL('../../../output/journey-map/', import.meta.url);
const shotPath = (name) => new URL(`${name}.png`, shots).pathname.replace(/^\/(\w:)/, '$1');
const at = (hhmm) => Date.parse(`2026-12-04T${hhmm}:00-05:00`);

// Enough of google.maps for the viewer: objects remember their options, the overlay projects linearly.
function fakeMaps(){
  const created = { polylines:[], circles:[], maps:[] };
  class MVC {
    constructor(options = {}){ this._o = { ...options }; this._l = {}; }
    get(key){ return this._o[key]; }
    set(key, value){ this._o[key] = value; }
    setOptions(options){ Object.assign(this._o, options); }
    addListener(name, fn){ (this._l[name] ||= []).push(fn); return { remove(){} }; }
    trigger(name, ...args){ (this._l[name] || []).forEach((fn) => fn(...args)); }
  }
  const num = (v) => (typeof v === 'function' ? v() : v);
  class LatLng { constructor(lat, lng){ if (typeof lat === 'object') { this.a = num(lat.lat); this.b = num(lat.lng); } else { this.a = lat; this.b = lng; } } lat(){ return this.a; } lng(){ return this.b; } toJSON(){ return { lat:this.a, lng:this.b }; } }
  class LatLngBounds {
    constructor(){ this.points = []; }
    extend(p){ this.points.push(new LatLng(p)); return this; }
    getNorthEast(){ return new LatLng(Math.max(...this.points.map((p) => p.a)), Math.max(...this.points.map((p) => p.b))); }
    getSouthWest(){ return new LatLng(Math.min(...this.points.map((p) => p.a)), Math.min(...this.points.map((p) => p.b))); }
    getCenter(){ const ne = this.getNorthEast(), sw = this.getSouthWest(); return new LatLng((ne.a + sw.a) / 2, (ne.b + sw.b) / 2); }
  }
  class Map extends MVC {
    constructor(el, options){ super(options); this.zoom = options.zoom; this.center = new LatLng(options.center); this.overlays = []; this.pane = document.createElement('div'); this.pane.style.cssText = 'position:absolute;inset:0;background:#e6ebef'; el.appendChild(this.pane); created.maps.push(this); }
    redraw(){ this.overlays.forEach((overlay) => overlay.draw()); }
    getZoom(){ return this.zoom; }
    setZoom(zoom){ this.zoom = zoom; this.trigger('zoom_changed'); this.redraw(); }
    getCenter(){ return this.center; }
    setCenter(center){ this.center = new LatLng(center); this.redraw(); }
    fitBounds(bounds){ this.center = bounds.getCenter(); this.zoom = 12; this.fits = (this.fits || 0) + 1; this.trigger('zoom_changed'); this.redraw(); }
    panTo(center){ this.setCenter(center); }
    panBy(){}
  }
  class Polyline extends MVC {
    constructor(options){ super(options); this.path = []; created.polylines.push(this); }
    setMap(map){ this._o.map = map; } getMap(){ return this._o.map; }
    setPath(path){ this.path = path; }
  }
  class Circle extends MVC { constructor(options){ super(options); created.circles.push(this); } setMap(map){ this._o.map = map; } getMap(){ return this._o.map; } }
  class OverlayView extends MVC {
    setMap(map){ if (map) { this.map = map; map.overlays.push(this); this.onAdd(); this.draw(); } else { this.onRemove?.(); } }
    getPanes(){ return { overlayMouseTarget:this.map.pane }; }
    getProjection(){ const map = this.map; return { fromLatLngToDivPixel:(ll) => { const scale = 256 * 2 ** map.zoom / 360; return { x:(ll.lng() - map.center.lng()) * scale + map.pane.clientWidth / 2, y:(map.center.lat() - ll.lat()) * scale * 1.23 + map.pane.clientHeight / 2 }; } }; }
    static preventMapHitsFrom(){} static preventMapHitsAndGesturesFrom(){}
  }
  window.google = { maps:{ Map, Polyline, Circle, OverlayView, LatLng, LatLngBounds, SymbolPath:{ CIRCLE:0 } } };
  window.__maps = created;
}

async function openPage(browser, { width = 1440, height = 900, maps = true } = {}){
  const page = await browser.newPage({ viewport:{ width, height } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://payroll.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/libraries/')) return route.fulfill({ contentType:'application/javascript; charset=utf-8', body:await readFile(new URL(path.replace('/libraries/', ''), libraries)) });
    return route.fulfill({ contentType:'text/html', body:'<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px Inter,Arial,sans-serif;background:#f2f4f7}main{padding:12px}</style><main><div id="host"></div></main>' });
  });
  if (maps) await page.addInitScript(fakeMaps);
  await page.goto('https://payroll.test/');
  await page.addScriptTag({ url:'https://payroll.test/libraries/apps/payroll/journey-map.js' });
  return { page, errors };
}
async function mount(page, day, options = {}){
  await page.evaluate(({ day, options }) => {
    window.saved = [];
    window.queries = [];
    window.opened = [];
    window.settingsCalls = [];
    const defaults = { retention_days:90, excluded_user_ids:['u_gone'], geofence_m:150, record_breaks:true, sampling:{ moving_interval_s:15, still_interval_s:300, distance_filter_m:25, max_accuracy_m:100, batch_max_points:200, upload_every_s:120 } };
    window.handle = window.FirstMateJourneyMap.mount(document.getElementById('host'), {
      orgId:'org_1', date:'2026-12-04', canEditColors:true, mapsTimeoutMs:300, ...options,
      load:async (query) => { window.queries.push(query); return JSON.parse(JSON.stringify(day)); },
      saveGroupColor:async (groupId, color) => { window.saved.push([groupId, color]); return { ok:true }; },
      settings:async (body) => { window.settingsCalls.push(body ?? null); return { ok:true, settings:body ? { ...defaults, ...body, sampling:{ ...defaults.sampling, ...body.sampling } } : defaults }; },
      onOpen:(what) => { window.opened.push(what); return true; }
    });
  }, { day, options });
  await page.waitForSelector('[data-jm-person-card]');
}
const replayTo = (page, hhmm) => page.evaluate((time) => {
  const input = document.querySelector('[data-jm-range]');
  input.value = String(Math.round((time - Number(input.dataset.start || 0)) / 60000));
  input.dispatchEvent(new Event('input', { bubbles:true }));
}, at(hhmm));
const labels = (page, selector) => page.$$eval(selector, (els) => els.map((el) => el.getAttribute('aria-label')));

test('journey map draws the seeded day honestly and replays it', async () => {
  await mkdir(shots, { recursive:true });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    const { page, errors } = await openPage(browser);
    await mount(page, trackingDay);
    await page.waitForFunction(() => window.__maps.polylines.length > 0);

    // Everyone, with why a track is missing.
    const cards = await page.$$eval('[data-jm-person-card]', (els) => els.map((el) => ({ id:el.dataset.jmPersonCard, badge:el.querySelector('.jm-badge').textContent.trim() })));
    assert.deepEqual(cards.map((card) => card.id), ['u_ana', 'u_ben', 'u_carla', 'u_dev', 'u_eli']);
    assert.equal(cards.find((card) => card.id === 'u_carla').badge, 'App open only');
    assert.equal(cards.find((card) => card.id === 'u_eli').badge, 'No app');
    // The group word comes from terminology.
    assert.ok(await page.$eval('[data-jm-filter="group"]', (el) => el.options[0].textContent === 'All crews'));

    // Tracks by method: Ben's few-readings leg is dashed in his colour; gaps are dotted grey; three geofences.
    const lines = await page.evaluate(() => window.__maps.polylines.map((line) => ({ color:line.get('strokeColor'), opacity:line.get('strokeOpacity'), icon:line.get('icons')?.[0]?.icon?.path, visible:line.get('visible') !== false, points:line.path.length })));
    assert.ok(lines.some((line) => line.color === '#3b82f6' && line.icon === 'M 0,-1 0,1' && line.opacity === 0), 'dashed straight segment');
    assert.equal(lines.filter((line) => line.color === '#98a2b3' && line.icon === 0).length, 3, 'gaps: Carla twice, Dev once');
    assert.ok(lines.some((line) => line.color === '#15803d' && line.icon === undefined && line.opacity > .9 && line.points > 20), 'Dev solid along roads');
    assert.equal(await page.evaluate(() => window.__maps.circles.length), 3);
    // Two people on one road are drawn side by side, not on top of each other.
    const firsts = await page.evaluate(() => window.__maps.polylines.filter((line) => ['#1d4ed8', '#3b82f6'].includes(line.get('strokeColor')) && line.get('icons') === undefined && line.path.length > 40).map((line) => line.path[0]));
    assert.ok(firsts.length >= 2 && Math.abs(firsts[0].lng - firsts[1].lng) + Math.abs(firsts[0].lat - firsts[1].lat) > 1e-6);

    // Projects are pins with who came; supplier stop and gap label are on the map.
    assert.deepEqual((await labels(page, '.jm-proj button')).sort(), ['14 Maple St', '22 Oak Rd', '5 Birch Ln']);
    assert.ok((await page.textContent('.jm-layer')).includes('No location 4 h 19 m'));
    await page.screenshot({ path:shotPath('desktop-day') });

    // Ben's timeline: the peel-off to the supplier with the receipt, linked.
    await page.click('[data-jm-person="u_ben"]');
    const ben = await page.$$eval('[data-jm-person-card="u_ben"] .jm-row', (rows) => rows.map((row) => row.textContent.replace(/\s+/g, ' ').trim()));
    assert.ok(ben.some((row) => row.includes('Drove 14 min to Home Depot')), ben.join('\n'));
    // No URLs from the server: the receipt opens by its id and project, and says where its time came from.
    assert.ok(ben.some((row) => row.includes('Time printed on the receipt')), ben.join('\n'));
    assert.ok(ben.some((row) => /The nearest reading on their track \(within .+\) · 2 min from that moment/.test(row)), ben.join('\n'));
    assert.match(await page.textContent('[data-jm-person-card="u_ben"] .jm-dropped'), /Readings left out: 1 too inaccurate, 1 impossible jumps/);
    await page.click('[data-jm-person-card="u_ben"] [data-jm-open^="receipt:"]');
    assert.deepEqual(await page.evaluate(() => window.opened), [{ type:'receipt', id:'rc_ben_1', project_id:'p_maple' }]);
    assert.match(await page.textContent('[data-jm-legend]'), /Lines of closed shifts follow the roads/);
    assert.ok(ben.some((row) => row.includes('Stop at Home Depot') && row.includes('23 min')));
    assert.ok(ben.some((row) => row.includes('Bought materials at Home Depot, 10:42 AM, $184.20')));
    assert.ok(ben.some((row) => row.includes('Few readings: drawn as a straight line')));
    assert.equal(await page.$eval('[data-jm-person-card="u_ben"] [data-jm-open="receipt:rc_ben_1:p_maple"]', (el) => el.textContent), 'Receipt');
    assert.equal(await page.evaluate(() => window.handle.inspect().focus), 'u_ben');
    // A row opens a card on the map for it.
    await page.click('[data-jm-person-card="u_ben"] .jm-row.stop >> nth=2');
    assert.match(await page.textContent('[data-jm-card]'), /Home Depot[\s\S]*\$184\.20/);
    await page.screenshot({ path:shotPath('desktop-ben-supplier') });

    // Carla's permission change is explained, with when it happened.
    await page.click('[data-jm-person="u_carla"]');
    const carla = await page.textContent('[data-jm-person-card="u_carla"] .jm-perm');
    assert.match(carla, /Background location is denied/);
    assert.match(carla, /7:13 AM\s*Only while the app is open/);
    assert.match(await page.textContent('[data-jm-person-card="u_carla"]'), /No location for 4 h 19 m/);

    // Replay: the group clocks in together (one stacked marker), Ben peels off to the supplier, Carla is last seen.
    await page.click('[data-jm-person="u_carla"]');
    assert.equal(await page.evaluate(() => window.handle.inspect().focus), '');
    await page.evaluate(() => { const input = document.querySelector('[data-jm-range]'); input.dataset.start = String(Date.parse('2026-12-04T07:00:00-05:00')); });
    await replayTo(page, '07:04');
    let who = await labels(page, '.jm-who button, .jm-stack button');
    assert.ok(who.includes('2 people here') || who.includes('3 people here'), who.join(' | '));
    await replayTo(page, '10:40');
    who = await labels(page, '.jm-who button, .jm-stack button');
    assert.ok(who.includes('Ben Carter, 10:40 AM'), who.join(' | '));
    assert.ok(who.includes('Carla Diaz: last seen 7:13 AM'), who.join(' | '));
    assert.ok(who.includes('Dev Patel, 10:40 AM'));
    assert.equal(await page.textContent('[data-jm-now]'), '10:40 AM');
    // A stack opens into its members.
    await replayTo(page, '07:04');
    await page.click('.jm-stack button[aria-label$="people here"]');
    assert.equal(await page.$$eval('.jm-fan', (els) => els.length), 1);
    await page.click('[data-jm-whole]');
    assert.equal(await page.evaluate(() => window.handle.inspect().time), null);

    // Filters: group, project, branch with one branch's people.
    await page.selectOption('[data-jm-filter="group"]', 'g_gut');
    assert.deepEqual(await page.evaluate(() => window.handle.inspect().people), ['u_dev', 'u_eli']);
    await page.click('[data-jm-clear]');
    await page.selectOption('[data-jm-filter="project"]', 'p_maple');
    assert.deepEqual(await page.evaluate(() => window.handle.inspect().people), ['u_ana', 'u_ben', 'u_carla']);
    await page.selectOption('[data-jm-filter="branch"]', 'b_durham');
    assert.match(await page.textContent('[data-jm-state]'), /Nobody matches these filters/);
    await page.click('[data-jm-clear]');

    // Group colour: saved through the server, then the day is read again.
    const loads = await page.evaluate(() => window.queries.length);
    await page.$eval('[data-jm-group-color="g_gut"]', (input) => { input.value = '#9333ea'; input.dispatchEvent(new Event('change', { bubbles:true })); });
    await page.waitForFunction((n) => window.queries.length > n, loads);
    assert.deepEqual(await page.evaluate(() => window.saved), [['g_gut', '#9333ea']]);

    // Tracking settings: read, leave someone out, saved whole (distances back in meters), then the day again.
    await page.waitForSelector('[data-jm-settings-open]');
    await page.click('[data-jm-settings-open]');
    await page.waitForSelector('[data-jm-settings-form] input[name=geofence_m]');
    assert.equal(await page.$eval('[data-jm-settings-form] input[name=geofence_m]', (el) => el.value), '492');
    await page.check('[data-jm-settings-form] input[name=excluded][value=u_carla]');
    await page.fill('[data-jm-settings-form] input[name=retention_days]', '3');
    await page.click('[data-jm-settings-form] button[type=submit]');
    assert.match(await page.textContent('[data-jm-settings-form] .jm-error'), /from 7 to 730/);
    await page.fill('[data-jm-settings-form] input[name=retention_days]', '60');
    await page.screenshot({ path:shotPath('desktop-settings') });
    const before = await page.evaluate(() => window.queries.length);
    await page.click('[data-jm-settings-form] button[type=submit]');
    await page.waitForFunction((n) => window.queries.length > n, before);
    const saved = await page.evaluate(() => window.settingsCalls.at(-1));
    assert.equal(saved.retention_days, 60);
    assert.equal(saved.geofence_m, 150);
    assert.deepEqual(saved.excluded_user_ids.sort(), ['u_carla', 'u_gone']);
    assert.equal(saved.sampling.max_accuracy_m, 100);
    assert.equal(await page.$eval('[data-jm-settings]', (el) => el.hidden), true);
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await browser.close();
  }
});

test('journey map: one shift, a phone-width sheet, switched off, and no map', async () => {
  await mkdir(shots, { recursive:true });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    // The shift button: the person comes from the shift; on a narrow container the timeline is a bottom sheet.
    const phone = await openPage(browser, { width:390, height:844 });
    await mount(phone.page, trackingDay, { shiftId:'time_shift_dev_1204' });
    const first = await phone.page.evaluate(() => window.queries[0]);
    assert.equal(first.shift_id, 'time_shift_dev_1204');
    assert.ok(first.tz, 'the browser time zone goes with every day request');
    assert.deepEqual(await phone.page.evaluate(() => window.handle.inspect().people), ['u_dev']);
    assert.equal(await phone.page.$eval('[data-jm-panel]', (el) => getComputedStyle(el).position), 'absolute');
    const dev = await phone.page.$$eval('[data-jm-person-card="u_dev"] .jm-row', (rows) => rows.map((row) => row.textContent.replace(/\s+/g, ' ').trim()));
    assert.ok(dev.some((row) => row.includes('No location for 31 min') && row.includes('Location services off')), dev.join('\n'));
    assert.ok(dev.some((row) => row.includes('On site at 5 Birch Ln')));
    await phone.page.screenshot({ path:shotPath('phone-dev-shift') });
    await phone.page.click('[data-jm-grip]');
    assert.ok(await phone.page.$eval('[data-journey-map]', (el) => el.classList.contains('is-sheet-low')));
    // Moving a day reads that date.
    await phone.page.click('[data-jm-day="-1"]');
    await phone.page.waitForFunction(() => window.queries.length === 2);
    assert.equal(await phone.page.evaluate(() => window.queries[1].date), '2026-12-03');
    assert.deepEqual(phone.errors, []);
    await phone.page.close();

    // Switched off for the organization.
    const off = await openPage(browser);
    await off.page.evaluate((day) => { day.tracking.enabled = false; window.offDay = day; }, structuredClone(trackingDay));
    await off.page.evaluate(() => { window.handle = window.FirstMateJourneyMap.mount(document.getElementById('host'), { orgId:'o', date:'2026-12-04', load:async () => window.offDay }); });
    await off.page.waitForSelector('.jm-root.is-off');
    assert.match(await off.page.textContent('[data-jm-state]'), /Location tracking is off/);
    assert.equal(await off.page.$$eval('[data-jm-filter]', (els) => els.length), 0);
    await off.page.screenshot({ path:shotPath('desktop-switched-off') });
    await off.page.close();

    // No Google Maps: the timeline still tells the day.
    const nomap = await openPage(browser, { maps:false });
    await mount(nomap.page, trackingDay);
    await nomap.page.waitForFunction(() => window.handle.inspect().mapsFailed);
    assert.match(await nomap.page.textContent('[data-jm-state]'), /The map could not be loaded/);
    assert.equal(await nomap.page.$$eval('[data-jm-person-card]', (els) => els.length), 5);
    await nomap.page.close();
  } finally {
    await browser.close();
  }
});

test('journey map model: where someone was, and the day as rows', async () => {
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    const { page } = await openPage(browser, { maps:false });
    const result = await page.evaluate(({ day, times }) => {
      const model = window.FirstMateJourneyMap.model;
      const person = (id) => day.people.find((entry) => entry.user_id === id);
      return {
        carla9:model.positionAt(person('u_carla'), times.nine),
        ben1040:model.positionAt(person('u_ben'), times.tenForty),
        eli9:model.positionAt(person('u_eli'), times.nine),
        beforeShift:model.positionAt(person('u_ana'), times.six),
        ana:model.buildTimeline(person('u_ana'), day).map((row) => row.kind),
        groupFilter:model.filterPeople(day, { group:'g_roof' }).map((entry) => entry.user_id),
        clusters:model.clusterPoints([{ x:0, y:0 }, { x:10, y:0 }, { x:100, y:0 }], 24).map((cluster) => cluster.items.length)
      };
    }, { day:trackingDay, times:{ nine:at('09:00'), tenForty:at('10:40'), six:at('06:00') } });
    assert.equal(result.carla9.state, 'lost');
    assert.equal(result.ben1040.state, 'still');
    assert.ok(Math.abs(result.ben1040.lat - 35.812) < 0.001);
    assert.equal(result.eli9, null);
    assert.equal(result.beforeShift, null);
    assert.deepEqual(result.ana.slice(0, 4), ['clock_in', 'stop', 'drive', 'stop']);
    assert.equal(result.ana.at(-1), 'clock_out');
    assert.deepEqual(result.groupFilter, ['u_ana', 'u_ben', 'u_carla']);
    assert.deepEqual(result.clusters, [2, 1]);
    await page.close();
  } finally {
    await browser.close();
  }
});
