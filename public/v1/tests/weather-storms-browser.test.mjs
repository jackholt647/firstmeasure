// Storms on a map: the layer, the marks, the strip and a house's history (docs/architecture/weather.md, "In the browser").
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { launch } from './helpers/weather-forecast.mjs';

const HAIL = { bands: [[0.75, 'Penny', '#f9a8d4'], [1, 'Quarter', '#ec4899'], [1.5, 'Ping-pong ball', '#be185d'], [2, 'Egg', '#831843']].map(([from_in, name, color]) => ({ from_in, name, color })), show_from_in: 0.75, damage_from_in: 1, near_miles: 1.5 };
const STORMS = [{ day: '2026-04-25', live: false, version: 1, peak_in: 2.2, reports: {} }, { day: '2025-06-01', live: false, version: 1, peak_in: 1.2, reports: {} }];
// Every cell west of -97.35 has the storm's hail, every cell east of it none.
const cells = (inches) => { const tile = Buffer.alloc(102 * 102); for (let y = 0; y < 102; y += 1) for (let x = 0; x < 102; x += 1) if (x < 65) tile[y * 102 + x] = Math.round(inches / 0.02); return gzipSync(tile).toString('base64'); };
const TYPES = { js: 'text/javascript', css: 'text/css' };

/** Enough of google.maps for the pieces: a flat projection, one pane, and an idle event after every move. */
function fakeMaps(){
  const num = (v) => typeof v === 'function' ? v() : v, made = { lines: [] };
  class LatLng { constructor(a, b){ if (typeof a === 'object') { this.a = num(a.lat); this.b = num(a.lng); } else { this.a = a; this.b = b; } } lat(){ return this.a; } lng(){ return this.b; } }
  class LatLngBounds { constructor(sw, ne){ this.sw = new LatLng(sw); this.ne = new LatLng(ne); } getSouthWest(){ return this.sw; } getNorthEast(){ return this.ne; } }
  class Map {
    constructor(el){ this.el = el; this.on = {}; this.overlays = []; this.zoom = 11; this.pane = document.createElement('div'); this.pane.style.cssText = 'position:absolute;left:0;top:0'; el.style.position = 'relative'; el.append(this.pane); made.map = this; }
    addListener(name, run){ (this.on[name] ||= []).push(run); return { remove: () => { this.on[name] = this.on[name].filter((one) => one !== run); } }; }
    fire(name, ...values){ for (const run of this.on[name] || []) run(...values); }
    fitBounds(bounds){ this.bounds = bounds; for (const one of this.overlays) one.draw(); setTimeout(() => this.fire('idle')); }
    getBounds(){ return this.bounds; } getZoom(){ return this.zoom; }
  }
  class OverlayView {
    setMap(map){ if (map) { this.map = map; map.overlays.push(this); setTimeout(() => { if (!this.map) return; this.onAdd(); this.draw(); }); } else { this.onRemove(); this.map = null; } }
    getPanes(){ const { pane } = this.map; return { overlayLayer: pane, overlayMouseTarget: pane, floatPane: pane }; }
    getProjection(){ const { map } = this; return map && { fromLatLngToDivPixel: (at) => ({ x: (at.lng() - map.bounds.sw.b) / (map.bounds.ne.b - map.bounds.sw.b) * map.el.clientWidth, y: (map.bounds.ne.a - at.lat()) / (map.bounds.ne.a - map.bounds.sw.a) * map.el.clientHeight }) }; }
  }
  class Polyline { constructor(options){ this.map = options.map; made.lines.push(this); } setMap(map){ this.map = map; } }
  window.google = { maps: { Map, OverlayView, LatLng, LatLngBounds, Polyline, ControlPosition: {} } };
  window.made = made;
}

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

async function opened({ width = 900, fail = {} } = {}, run){
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, locale: 'en-US', timezoneId: 'UTC' }), page = await context.newPage(), errors = [], asked = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://weather.test/**', async (route) => {
    const url = new URL(route.request().url()), path = url.pathname.replace(/^\/v1\/weather\/organizations\/org/, ''), json = (body) => route.fulfill({ json: { ok: true, ...body } });
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="host" style="width:${width}px;height:460px"></div>` });
    if (!url.pathname.startsWith('/v1/')) return route.fulfill({ contentType: TYPES[url.pathname.split('.').pop()], body: await readFile(new URL(`../..${url.pathname}`, import.meta.url)) });
    asked.push(`${path}${url.searchParams.get('day') ? ` ${url.searchParams.get('day')}` : ''}`);
    if (fail[path]) { fail[path] -= 1; return route.fulfill({ status: 503, json: { ok: false } }); }
    if (path === '/storms') return json({ storms: STORMS, coverage: { from: '2020-10-14', until: '2026-12-31' }, hail: HAIL });
    if (path === '/storms/tiles') return json({ detail: 'fine', tiles: [{ lat: 32, lng: -98, max_in: 2.2, cells: cells(url.searchParams.get('day') === '2025-06-01' ? 1.2 : 2.2) }] });
    if (path === '/storms/reports') return json({ reports: [{ id: 'a', kind: 'hail', magnitude: 1.75, lat: 32.75, lng: -97.4, at: '2026-04-25T22:10:00Z' }, { id: 'b', kind: 'tornado', magnitude: null, lat: 32.7, lng: -97.3, at: '2026-04-25T22:30:00Z' }],
      warnings: [{ id: 'w', kind: 'severe', issued_at: '2026-04-25T22:00:00Z', expires_at: '2026-04-25T22:45:00Z', hail_in: 1.75, wind_mph: 60, polygons: [[{ lat: 32.8, lng: -97.4 }, { lat: 32.7, lng: -97.4 }, { lat: 32.7, lng: -97.3 }]] }] });
    return json({ hail: HAIL, places: route.request().postDataJSON().points.map(({ id }) => ({ id, worst: { day: '2026-04-25', hail_in: 2.2, near_in: 2.2, report: null }, storms: [{ day: '2026-04-25', hail_in: 2.2, near_in: 2.2, report: null }, { day: '2025-06-01', hail_in: 0.72, near_in: 0.9, report: null }] })) });
  });
  await page.goto('http://weather.test/');
  await page.evaluate(fakeMaps);
  for (const name of ['weather', 'storm-layer', 'storm-marks', 'storm-strip', 'house-storms', 'storm-map']) await page.addScriptTag({ url: `/libraries/platform-weather/${name}.js` });
  try { await run(page, asked); assert.deepEqual(errors, []); } finally { await context.close(); }
}
const mount = (page, options = {}) => page.evaluate((options) => { window.view = window.FirstMateWeather.stormMap(document.getElementById('host'), { orgId: 'org', box: { south: 32.6, north: 32.9, west: -97.5, east: -97.2 }, ...options }); }, options);
const strip = (page) => page.locator('.fmw-strip-facts').innerText();
/** The painted colour where a place is on the map, as [r, g, b, a]; the newest picture when two cross. */
const painted = (page, lat, lng) => page.evaluate(([lat, lng]) => { const node = [...document.querySelectorAll('.fmw-hail')].at(-1); if (!node) return null; const box = node.__box, at = node.getContext('2d').getImageData(Math.round((lng - box.west) / (box.east - box.west) * node.width), Math.round((box.north - lat) / (box.north - box.south) * node.height), 1, 1).data; return [...at]; }, [lat, lng]);

test('the hail is painted where it fell, in the band of its size, and a picked storm brings its reports and warnings', () => opened({}, async (page, asked) => {
  await mount(page);
  await page.waitForSelector('.fmw-hail.is-on');
  assert.match(await strip(page), /^2 storms/);
  assert.deepEqual([await painted(page, 32.75, -97.45), (await painted(page, 32.75, -97.25))[3]], [[131, 24, 67, 255], 0]);
  assert.equal(await page.locator('.fmw-mark').count(), 0, 'every storm at once has no reports on it');
  await page.locator('.fmw-bars i[data-day="2026-04-25"]').click({ force: true });
  await page.waitForSelector('.fmw-mark[data-id="w:w"]:not(.is-new) > span');
  assert.match(await strip(page), /Apr 25, 2026[\s\S]*2\.2 in/);
  const said = await page.locator('.fmw-mark > span').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')).sort());
  assert.deepEqual(said, ['1.75 in hail reported, 10:10 PM', 'Severe thunderstorm warning, 10:00 PM–10:45 PM, 1.75 in, 60 mph', 'Tornado reported, 10:30 PM']);
  assert.equal(await page.locator('.fmw-mark[data-id="r:a"] > span').evaluate((one) => getComputedStyle(one).backgroundColor), 'rgb(190, 24, 93)', 'a report has the colour of its size');
  assert.equal(await page.evaluate(() => window.made.lines.filter((one) => one.map).length), 1);
  await page.locator('[data-fmw-all]').click();
  await page.waitForFunction(() => !document.querySelector('.fmw-mark') && !window.made.lines.some((one) => one.map));
  assert.equal(asked.filter((one) => one === '/storms').length, 1, 'the storms in view are read once');
}));

test('a size hides what was smaller, and an arrow key steps through what is left', () => opened({}, async (page) => {
  await mount(page, { day: '2025-06-01' });
  await page.waitForSelector('.fmw-hail.is-on');
  assert.deepEqual(await painted(page, 32.75, -97.45), [236, 72, 153, 255]);
  await page.locator('[data-fmw-min="1.5"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.fmw-hail').length === 1);
  assert.equal((await painted(page, 32.75, -97.45))[3], 0);
  assert.equal(await page.locator('.fmw-bars i.is-off').count(), 1);
  await page.locator('.fmw-track').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => window.view.day() === '2026-04-25');
}));

test('a read that fails on the way is tried again, and a map that is gone leaves nothing behind', () => opened({ fail: { '/storms': 1, '/storms/tiles': 1 } }, async (page, asked) => {
  await mount(page);
  await page.waitForSelector('.fmw-hail.is-on', { timeout: 15000 });
  assert.equal(asked.filter((one) => one === '/storms').length, 2);
  await page.evaluate(() => { window.view.destroy(); window.made.map.fire('idle'); });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#host *').count(), 0);
  assert.equal(await page.evaluate(() => Object.values(window.made.map.on).flat().length), 0, 'no listener stays on the map');
}));

test('a house says its largest hail first and opens into the rest; close by is said where the house itself had none', () => opened({ width: 320 }, async (page) => {
  await page.evaluate(() => { window.FirstMateWeather.houseStorms(document.getElementById('host'), { orgId: 'org', point: { lat: 32.75, lng: -97.45 } }); });
  const head = page.locator('.fmw-house-head[aria-expanded]');
  await head.waitFor();
  assert.match(await head.innerText(), /About 2\.2 in Apr 25, 2026\s+2 storms/);
  assert.equal(await head.locator('.fmw-dot').evaluate((one) => getComputedStyle(one).getPropertyValue('--c')), '#831843', 'the colours come with the house');
  await head.click();
  assert.equal(await page.locator('.fmw-fold').getAttribute('class'), 'fmw-fold is-open');
  assert.match(await page.locator('.fmw-row').nth(1).innerText(), /Jun 1, 2025[\s\S]*0\.9 in close by/);
}));

test('a size never reads as the band above it', () => opened({}, async (page) => {
  assert.deepEqual(await page.evaluate(() => { const W = window.FirstMateWeather; return [W.size(1.46), W.shortSize(1.46), W.size(1.5), W.size(1.75), W.shortSize(2.2), W.size(0.98)]; }), ['1.4 in', '1.4″', '1.5 in', '1.75 in', '2.2″', '0.9 in']);
}));

test('every width keeps the facts, the sizes and the time line inside', () => opened({ width: 900 }, async (page) => {
  await mount(page, { day: '2026-04-25' });
  await page.waitForSelector('.fmw-hail.is-on');
  for (const width of [240, 300, 390, 560, 700, 1000]) {
    await page.evaluate((width) => { document.getElementById('host').style.width = `${width}px`; }, width);
    await page.waitForTimeout(120);
    assert.deepEqual(await page.evaluate(() => { const frame = document.querySelector('.fmw-strip').getBoundingClientRect(); return [...document.querySelectorAll('.fmw-strip-facts,.fmw-key,.fmw-track')].filter((one) => { const at = one.getBoundingClientRect(); return !at.width || at.left < frame.left - 0.5 || at.right > frame.right + 0.5 || at.bottom > frame.bottom + 0.5; }).map((one) => one.className); }), [], `at ${width}`);
  }
}));

test('a map drawn in a closed panel waits, then frames its place at every size until the person moves it', () => opened({}, async (page, asked) => {
  await page.evaluate(() => { const host = document.getElementById('host'); host.style.display = 'none'; window.fits = 0; const { fitBounds } = window.google.maps.Map.prototype; window.google.maps.Map.prototype.fitBounds = function (...all) { window.fits += 1; return fitBounds.apply(this, all); }; });
  await mount(page);
  await page.waitForFunction(() => window.made.map);
  await page.waitForTimeout(150);
  assert.deepEqual([asked.length, await page.evaluate(() => window.fits)], [0, 0], 'nothing is read for a map nobody can see');
  await page.evaluate(() => { document.getElementById('host').style.display = ''; });
  await page.waitForSelector('.fmw-hail.is-on');
  assert.equal(await page.evaluate(() => window.fits), 1);
  await page.evaluate(() => { document.getElementById('host').style.width = '500px'; });
  await page.waitForFunction(() => window.fits === 2);
  await page.locator('.fmw-map-canvas').dispatchEvent('pointerdown');
  await page.evaluate(() => { document.getElementById('host').style.width = '700px'; });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.fits), 2, 'where the person looks is theirs');
}));
