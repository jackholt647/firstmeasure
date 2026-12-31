// GP-642: the Canvassing app (docs/architecture/canvassing.md, "The browser"). Runs the real app files, API client and
// window manager in Chromium against a stubbed portal, stubbed /v1/canvassing routes and a stub google.maps, on a phone
// and on a desktop: the manifest declares the tab and nothing is asked of the server before it is opened; the doors in
// view are read with a bbox; a tap on a door opens its sheet (a bottom sheet on the phone, the side panel on a
// desktop); one outcome tap posts one knock with a device-made idempotency key; a realtime message patches the one
// door it names (one GET /doors?ids=) without redrawing the others or reloading the area.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const lib = (file) => new URL(`../public/libraries/${file}`, import.meta.url);
const ORIGIN = 'https://canvassing.test';
const ORG = 'org_test';
const HERE = { lat: 32.7767, lng: -96.797 };

const OUTCOMES = [
  { id: 'not_home', label: 'Not home', color: '#f59e0b', icon: 'fa-door-closed', order: 10, contact: false, lead_eligible: false, revisit_days: 2 },
  { id: 'not_interested', label: 'Not interested', color: '#64748b', icon: 'fa-thumbs-down', order: 20, contact: true, lead_eligible: false, revisit_days: 90 },
  { id: 'follow_up', label: 'Follow up', color: '#8b5cf6', icon: 'fa-clock', order: 30, contact: true, lead_eligible: true, revisit_days: 3 },
  { id: 'appointment_set', label: 'Appointment set', color: '#16a34a', icon: 'fa-calendar-check', order: 40, contact: true, lead_eligible: true, appointment: true },
  { id: 'do_not_knock', label: 'Do not knock', color: '#991b1b', icon: 'fa-ban', order: 90, contact: true, do_not_knock: true }
];
const door = (id, n, extra = {}) => ({ id, lat: HERE.lat + n * 0.0002, lng: HERE.lng + n * 0.0002, address: `${100 + n} Elm St, Dallas, TX`, outcome_id: null, knock_count: 0, revision: 1, ...extra });

// A stand-in for the Maps JavaScript API: enough of Map, OverlayView, Polygon, Circle and Geocoder for the app, with a
// flat projection, 'idle' after every camera change, and window.__fireMap(type, event) for map taps.
const GOOGLE_STUB = `(() => {
  const listeners = new Map();
  const on = (target, type, fn) => { const key = target; if (!listeners.has(key)) listeners.set(key, []); const entry = { type, fn }; listeners.get(key).push(entry); return { remove(){ const list = listeners.get(key); list.splice(list.indexOf(entry), 1); } }; };
  const fire = (target, type, event) => (listeners.get(target) || []).filter((l) => l.type === type).forEach((l) => l.fn(event));
  class LatLng { constructor(a, b){ if (typeof a === 'object') { this._lat = +a.lat; this._lng = +a.lng; } else { this._lat = +a; this._lng = +b; } } lat(){ return this._lat; } lng(){ return this._lng; } }
  class LatLngBounds { constructor(){ this.s = 90; this.w = 180; this.n = -90; this.e = -180; } extend(p){ const q = p instanceof LatLng ? p : new LatLng(p); this.s = Math.min(this.s, q.lat()); this.n = Math.max(this.n, q.lat()); this.w = Math.min(this.w, q.lng()); this.e = Math.max(this.e, q.lng()); return this; } getNorthEast(){ return new LatLng(this.n, this.e); } getSouthWest(){ return new LatLng(this.s, this.w); } }
  class MVCObject { addListener(type, fn){ return on(this, type, fn); } }
  class GMap extends MVCObject {
    constructor(div, options){ super(); this.div = div; this.center = new LatLng(options.center); this.zoom = options.zoom; this.overlays = new Set(); window.__gmap = this; setTimeout(() => this.changed(), 0); }
    pxPerDeg(){ return 256 * Math.pow(2, this.zoom) / 360; }
    size(){ return { w: this.div.clientWidth || 800, h: this.div.clientHeight || 600 }; }
    getBounds(){ const { w, h } = this.size(), k = this.pxPerDeg(); const b = new LatLngBounds(); b.extend({ lat: this.center.lat() - h / 2 / k, lng: this.center.lng() - w / 2 / k }); b.extend({ lat: this.center.lat() + h / 2 / k, lng: this.center.lng() + w / 2 / k }); return b; }
    getZoom(){ return this.zoom; } setZoom(z){ this.zoom = z; this.changed(); }
    getCenter(){ return this.center; } panTo(p){ this.center = new LatLng(p); this.changed(); } setCenter(p){ this.panTo(p); }
    fitBounds(b){ this.center = new LatLng((b.s + b.n) / 2, (b.w + b.e) / 2); this.changed(); }
    getProjection(){ return { fromLatLngToPoint: (p) => ({ x: (p.lng() + 180) / 360 * 256, y: (90 - p.lat()) / 180 * 256 }) }; }
    setOptions(){} setMapTypeId(t){ this.mapTypeId = t; }
    changed(){ clearTimeout(this.idleTimer); this.overlays.forEach((o) => o.draw()); this.idleTimer = setTimeout(() => fire(this, 'idle'), 10); }
  }
  class OverlayView extends MVCObject {
    setMap(map){ if (map) { this.map = map; map.overlays.add(this); this.onAdd(); this.draw(); } else if (this.map) { this.map.overlays.delete(this); this.onRemove(); this.map = null; } }
    getPanes(){ let pane = this.map.div.querySelector('.stub-pane'); if (!pane) { pane = document.createElement('div'); pane.className = 'stub-pane'; pane.style.cssText = 'position:absolute;left:0;top:0'; this.map.div.appendChild(pane); } return { overlayMouseTarget: pane }; }
    getProjection(){ const map = this.map; if (!map) return null; return { fromLatLngToDivPixel: (p) => { const { w, h } = map.size(), k = map.pxPerDeg(); return { x: (p.lng() - map.center.lng()) * k + w / 2, y: (map.center.lat() - p.lat()) * k + h / 2 }; } }; }
  }
  OverlayView.preventMapHitsFrom = () => {};
  class Shape extends MVCObject { constructor(options){ super(); this.options = options; (window.__shapes ||= []).push(this); } setMap(m){ this.options.map = m; } setOptions(o){ Object.assign(this.options, o); } setPaths(p){ this.options.paths = p; } setCenter(c){ this.options.center = c; } }
  class Geocoder { geocode(request, callback){ setTimeout(() => callback([{ formatted_address: '1 Draft Way, Dallas, TX', place_id: 'place_draft', types: ['street_address'] }], 'OK'), 5); } }
  window.google = { maps: { Map: GMap, OverlayView, LatLng, LatLngBounds, Polygon: Shape, Circle: Shape, Geocoder, Point: class { constructor(x, y){ this.x = x; this.y = y; } }, ControlPosition: { RIGHT_BOTTOM: 9 }, event: { trigger: fire } } };
  window.__fireMap = (type, event) => fire(window.__gmap, type, event);
})();`;

const PORTAL_STUB = `
  window.__APP = { userOrgId: '${ORG}', canvassingApiBase: '${ORIGIN}/v1/canvassing' };
  window.__route = { tab: 'canvassing' };
  const handlers = [];
  const patch = (next) => { for (const [key, value] of Object.entries(next)) { if (value == null) delete window.__route[key]; else window.__route[key] = value; } };
  window.Portal = {
    cfg: { orgId: '${ORG}' }, util: {}, ui: { showToast(title, body, ok){ (window.__toasts ||= []).push({ title, ok }); } },
    navigation: {
      read: () => ({ ...window.__route }),
      push(next){ (window.__nav ||= []).push(['push', next.door ?? null]); patch(next); }, replace(next){ (window.__nav ||= []).push(['replace', next.door ?? null]); patch(next); },
      backOrClose(keys, next){ (window.__nav ||= []).push(['close', null]); patch(next); },
      registerHandler(id, handler){ handlers.push(handler); return () => {}; }
    }
  };
  window.FirstMateEmbeddableApps = { registerApp(def){ window.__registered = def; } };
  window.PlatformRealtime = { subscribe(org, topic, handler){ window.__realtime = { org, topic, handler }; return () => {}; } };
  window.confirm = () => true;`;

function fixture(){
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0"><div id="mainPanels" style="position:fixed;inset:0"><div id="canvassingRoot" style="position:absolute;inset:0"></div></div>
  <script>${PORTAL_STUB}</script><script>${GOOGLE_STUB}</script>
  <script src="/libraries/window-manager/window-manager.js"></script>
  <script src="/libraries/select-list/select-list.js"></script>
  <script src="/libraries/canvassing-api/canvassing-api.js"></script>
  <script src="/libraries/apps/canvassing/map-layer.js"></script>
  <script src="/libraries/apps/canvassing/knock-sheet.js"></script>
  <script src="/libraries/apps/canvassing/territories.js"></script>
  <script src="/libraries/apps/canvassing/settings.js"></script>
  <script src="/libraries/apps/canvassing/app.js?v=test"></script></body></html>`;
}

// A door-knocking list (canvassing/lists.ts) for the list-mode tests: d3 knocked already, d1 and d4 to knock; d4 is a
// lead's house far from the map's area (only the list names it).
function doorListStub(){
  const far = door('d4', 250, { project_id: 'p_jones' });
  const entries = [
    { list_id: 'dl1', door_id: 'd3', position: 1, project_id: 'p_lee', contact_id: '', label: 'Lee gutters', state: 'knocked', knock_id: 'k_old', outcome_id: 'not_home', knocked_at: '2026-12-14T15:00:00Z', knocked_by: 'u_me', added_at: '2026-12-14T09:00:00Z' },
    { list_id: 'dl1', door_id: 'd1', position: 2, project_id: 'p_smith', contact_id: '', label: 'Smith roof', state: 'pending', knock_id: '', outcome_id: '', knocked_at: '', knocked_by: '', added_at: '2026-12-14T09:00:00Z' },
    { list_id: 'dl1', door_id: 'd4', position: 3, project_id: 'p_jones', contact_id: '', label: 'Jones siding', state: 'pending', knock_id: '', outcome_id: '', knocked_at: '', knocked_by: '', added_at: '2026-12-14T09:00:00Z' }
  ];
  const list = { id: 'dl1', branch_id: 'default', name: 'Elm Street leads', assignee_refs: ['organization_user:u_me'], scheduled_on: '', territory_id: '', status: 'open', created_by: 'u_boss', created_at: '2026-12-14T09:00:00Z', revision: 1 };
  const progress = () => ({ total: entries.length, knocked: entries.filter((e) => e.state === 'knocked').length, skipped: entries.filter((e) => e.state === 'skipped').length, remaining: entries.filter((e) => e.state === 'pending').length });
  return { far, entries, list, progress };
}

async function openCanvassing(browser, viewport, options = {}){
  const context = await browser.newContext({ viewport, hasTouch: viewport.width <= 820, geolocation: { latitude: HERE.lat, longitude: HERE.lng, accuracy: 12 }, permissions: ['geolocation'] });
  const page = await context.newPage();
  const errors = [];
  const calls = [];
  const doors = new Map([['d1', door('d1', 1)], ['d2', door('d2', 2)], ['d3', door('d3', 3, { outcome_id: 'not_home', knock_count: 1 })]]);
  const lists = options.lists ? doorListStub() : null;
  const listRead = () => ({ list: { ...lists.list, progress: lists.progress() }, entries: lists.entries.map((entry) => ({ ...entry, door: doors.get(entry.door_id) || (entry.door_id === 'd4' ? lists.far : null) })), outcomes: OUTCOMES });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: fixture() });
    if (url.pathname.startsWith('/libraries/')) {
      const file = lib(url.pathname.slice('/libraries/'.length));
      return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8', body: readFileSync(file, 'utf8') });
    }
    const prefix = `/v1/canvassing/organizations/${ORG}`;
    if (!url.pathname.startsWith(prefix)) return route.fulfill({ status: 404, body: '' });
    const path = url.pathname.slice(prefix.length);
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    calls.push({ method: request.method(), path, query: Object.fromEntries(url.searchParams), body });
    if (path === '/config') return json({ outcomes: OUTCOMES, settings: { enabled: true, appointment_type_ids: ['sales_appointment'], appointment_types_default: true }, you: { user_id: 'u_me', can_manage: true, can_configure: true } });
    if (path === '/team') return json({ people: [{ user_id: 'u_me', name: 'Riley Rep', knocks: 3, conversations: 1, appointments: 0, last_knock_at: '2026-12-15T15:00:00Z' }] });
    if (path === '/territories') return json({ territories: [{ id: 't1', name: 'Elm North', kind: 'turf', color: '#2563eb', status: 'active', revision: 1, assignee_refs: [], polygon: [[HERE.lat - .01, HERE.lng - .01], [HERE.lat + .01, HERE.lng - .01], [HERE.lat + .01, HERE.lng + .01], [HERE.lat - .01, HERE.lng + .01]] }] });
    if (path === '/doors' && request.method() === 'GET') {
      const ids = url.searchParams.get('ids');
      return json({ doors: [...doors.values()].filter((d) => !ids || ids.split(',').includes(d.id)), truncated: false });
    }
    const one = path.match(/^\/doors\/([^/]+)$/);
    if (one && request.method() === 'GET' && options.appointment && one[1] === 'd3') return json({ door: doors.get('d3'), knocks: [{ id: 'k_appt', door_id: 'd3', user_id: 'u_me', at: '2026-12-01T15:00:00Z', outcome_id: 'appointment_set', event_id: 'evt_1' }], appointment: options.appointment });
    if (one && request.method() === 'GET') return json({ door: doors.get(one[1]) || (lists && one[1] === 'd4' ? lists.far : undefined), knocks: [{ id: 'k_old', door_id: one[1], user_id: 'u_me', at: '2026-12-01T15:00:00Z', outcome_id: 'not_home', note: 'Dog in the yard', distance_m: 6 }] });
    if (lists && path === '/door-lists' && request.method() === 'GET') return json({ lists: [{ ...lists.list, progress: lists.progress() }] });
    if (lists && path === '/door-lists/dl1' && request.method() === 'GET') return json(listRead());
    const listEntry = lists && path.match(/^\/door-lists\/dl1\/entries\/([^/]+)$/);
    if (listEntry && request.method() === 'PATCH') {
      const entry = lists.entries.find((item) => item.door_id === listEntry[1]);
      if (entry.state === 'knocked') return json({ ok: false, error: 'door_list_entry_knocked' }, 400);
      entry.state = body.state;
      return json(listRead());
    }
    if (path === '/knocks' && request.method() === 'POST') {
      const current = doors.get(body.door_id) || (lists && body.door_id === 'd4' ? lists.far : null);
      const waiting = lists?.entries.find((entry) => entry.door_id === body.door_id && entry.state === 'pending');
      if (waiting) Object.assign(waiting, { state: 'knocked', outcome_id: body.outcome_id });
      const saved = { ...current, outcome_id: body.outcome_id, knock_count: (current.knock_count || 0) + 1, outcome_at: new Date().toISOString(), revision: current.revision + 1 };
      doors.set(saved.id, saved);
      return json({ door: saved, knock: { id: `k_${calls.length}`, door_id: saved.id, user_id: 'u_me', at: saved.outcome_at, outcome_id: body.outcome_id }, duplicate: false });
    }
    return json({ ok: false, error: 'not_stubbed' }, 404);
  });
  page.__calls = calls; page.__errors = errors;
  await page.goto(`${ORIGIN}/portal/`);
  await page.waitForFunction(() => window.__registered);
  return { context, page, errors, calls, doors, lists };
}

async function mount(page){
  await page.evaluate(() => { window.__handle = window.__registered.mount({ roots: { main: document.getElementById('canvassingRoot') } }); });
  await page.waitForFunction(() => document.querySelectorAll('.cv-pin').length === 3, null, { timeout: 8000 }).catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('[data-cv-status]')?.textContent, hidden: document.querySelector('.cv-app')?.hidden, zoom: window.__gmap?.zoom, pins: document.querySelectorAll('.cv-pin').length, toasts: window.__toasts })))} calls=${JSON.stringify(page.__calls)} errors=${page.__errors}`); });
}

test('the manifest declares the tab (More apps, offered before its files load) and nothing canvassing runs at page start', () => {
  const manifest = readFileSync(lib('apps/firstmate-apps-manifest.js'), 'utf8');
  const entry = manifest.slice(manifest.indexOf("id: 'portal.canvassing'"), manifest.indexOf("id: 'portal.feedback'"));
  assert.match(entry, /placement: 'more'/);
  assert.match(entry, /canvassing\/app\.js/);
  for (const file of ['map-layer.js', 'knock-sheet.js', 'territories.js', 'settings.js', '../canvassing-api/canvassing-api.js', '../select-list/select-list.js']) assert.ok(entry.includes(file), `bundles ${file}`);
  assert.match(manifest, /'portal\.canvassing': \{ visible:true, fullBleed:true/);
  const lazy = JSON.parse(readFileSync(lib('app-runtime/lazy-files.json'), 'utf8'));
  assert.ok(lazy.lazy.includes('libraries/apps/canvassing/app.js') && lazy.lazy.includes('libraries/canvassing-api/canvassing-api.js'));
  assert.ok(!lazy.start['libraries/apps/canvassing/app.js']);
});

test('phone: full-screen map, a tapped door opens the bottom sheet, one outcome tap posts one knock, realtime patches one marker', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors, calls, doors } = await openCanvassing(browser, { width: 390, height: 844 });
    assert.equal(calls.length, 0, 'nothing is asked of the server before the tab is opened');
    const registered = await page.evaluate(() => ({ id: window.__registered.id, capability: window.__registered.access?.capability, visible: window.__registered.visible }));
    assert.deepEqual(registered, { id: 'portal.canvassing', capability: 'canvassing.app', visible: true });
    await mount(page);

    const area = calls.find((call) => call.path === '/doors' && call.method === 'GET');
    assert.ok(area?.query.bbox && area.query.bbox.split(',').length === 4, 'doors are read for the area in view');
    const layout = await page.evaluate(() => {
      const map = document.querySelector('.cv-map').getBoundingClientRect();
      return { side: getComputedStyle(document.querySelector('.cv-tray')).display, mapW: map.width, mapH: map.height, today: document.querySelector('[data-cv-today-phone]').innerText.replace(/\s+/g, ' ').trim(), polygons: window.__shapes.filter((s) => s.options.paths?.length === 4).length };
    });
    assert.equal(layout.side, 'none');
    assert.ok(layout.mapW === 390 && layout.mapH === 844, `the map fills the screen (${layout.mapW}×${layout.mapH})`);
    assert.match(layout.today, /3 Knocks 1 Talks 0 Appts/);
    assert.equal(layout.polygons, 1, 'the territory is outlined');

    await page.locator('.cv-pin[data-door-id=d1]').tap();
    await page.waitForSelector('.cv-sheet-window[data-window-sheet=true] .cv-outcome');
    await page.waitForFunction(() => document.querySelector('[data-cv-history] [data-knock-id=k_old]'));
    await page.waitForTimeout(450); // the sheet slides up
    const sheet = await page.evaluate(() => {
      const el = document.querySelector('.cv-sheet-window'), box = el.getBoundingClientRect();
      const first = [...document.querySelectorAll('.cv-sheet > *')].slice(1).find((row) => row.offsetHeight > 0);
      return { top: box.top, bottom: box.bottom, address: el.querySelector('[data-cv-address]').textContent, firstRow: first.className, outcomes: [...el.querySelectorAll('.cv-outcome')].map((b) => b.textContent.trim()), tall: Math.round(el.querySelector('.cv-outcome').getBoundingClientRect().height), route: window.__route.door };
    });
    assert.equal(sheet.address, '101 Elm St, Dallas, TX');
    assert.equal(sheet.firstRow, 'cv-outcomes', 'the first row under the address is the outcomes');
    assert.deepEqual(sheet.outcomes, ['Not home', 'Not interested', 'Follow up', 'Appointment set', 'Do not knock']);
    assert.ok(sheet.tall >= 64, `outcome buttons are large (${sheet.tall}px)`);
    assert.ok(sheet.top > 40 && sheet.bottom <= 845, `a bottom sheet (${sheet.top}..${sheet.bottom})`);
    assert.equal(sheet.route, 'd1');
    // GP-657: the sheet body is its scroller. The window manager's own styles go in when the first window opens, after
    // canvassing.css, and its .fm-window-content{overflow:hidden} must not win.
    const scroll = await page.evaluate(() => {
      const body = document.querySelector('.cv-sheet-window-body');
      const out = { overflow: getComputedStyle(body).overflowY, touch: getComputedStyle(body).touchAction, after: [...document.head.children].findIndex((el) => el.id === 'fm-window-styles') > [...document.head.children].findIndex((el) => el.id === 'canvassing-app-styles') };
      return out;
    });
    assert.equal(scroll.overflow, 'auto', `the sheet body scrolls (${JSON.stringify(scroll)})`);
    assert.equal(scroll.touch, 'pan-y');
    // GP-657: the address is the title (street, town under it), and the outcomes sit in one row or even rows.
    const look = await page.evaluate(() => {
      const rows = new Map();
      for (const button of document.querySelectorAll('.cv-outcome')) { const top = Math.round(button.getBoundingClientRect().top); rows.set(top, (rows.get(top) || 0) + 1); }
      const head = document.querySelector('.cv-sheet-window-head h2');
      return { main: head.querySelector('.cv-title-main')?.textContent, sub: head.querySelector('.cv-title-sub')?.textContent, rows: [...rows.values()], clipped: [...document.querySelectorAll('.cv-outcome>span')].some((s) => s.scrollWidth > s.clientWidth + 1) };
    });
    assert.deepEqual([look.main, look.sub], ['101 Elm St', 'Dallas, TX']);
    assert.ok(look.rows.length === 1 || Math.max(...look.rows) - Math.min(...look.rows) <= 1, `outcome rows are even (${look.rows})`);
    assert.equal(look.clipped, false, 'no outcome label is cut off');
    if (process.env.CANVASSING_SHOTS) await page.screenshot({ path: `${process.env.CANVASSING_SHOTS}/phone-sheet.png` });

    await page.locator('.cv-outcome[data-cv-outcome=not_home]').tap();
    await page.waitForFunction(() => document.querySelector('.cv-outcome.is-current')?.dataset.cvOutcome === 'not_home');
    const knocks = calls.filter((call) => call.path === '/knocks');
    assert.equal(knocks.length, 1, 'one tap, one knock');
    assert.equal(knocks[0].body.door_id, 'd1');
    assert.equal(knocks[0].body.outcome_id, 'not_home');
    assert.match(knocks[0].body.idempotency_key, /^knock_[0-9a-f-]{20,}$/);
    assert.ok(Math.abs(knocks[0].body.device.lat - HERE.lat) < 1e-6 && knocks[0].body.device.accuracy_m === 12, 'the device position rides with the knock');
    assert.equal(knocks[0].body.branch_id, 'default');
    assert.match(await page.locator('[data-cv-today-phone]').innerText(), /4\s*Knocks/);

    // Realtime: another rep knocks d2. Only d2 is re-read and patched; the other pins are the same elements.
    await page.evaluate(() => { for (const pin of document.querySelectorAll('.cv-pin')) pin.__kept = true; });
    doors.set('d2', { ...doors.get('d2'), outcome_id: 'follow_up', knock_count: 1, revision: 2 });
    const before = calls.length;
    await page.evaluate(() => window.__realtime.handler({ topic: 'canvassing.changed', payload: { branch_id: 'default', door_ids: ['d2'] } }));
    await page.waitForFunction(() => document.querySelector('.cv-pin[data-door-id=d2] i').className.includes('fa-clock'));
    const after = await page.evaluate(() => ({
      kept: [...document.querySelectorAll('.cv-pin')].map((pin) => [pin.dataset.doorId, !!pin.__kept]),
      color: document.querySelector('.cv-pin[data-door-id=d2]').style.getPropertyValue('--pin-color'),
      topic: window.__realtime.topic, org: window.__realtime.org
    }));
    assert.deepEqual(after.kept.sort(), [['d1', true], ['d2', true], ['d3', true]], 'markers are patched, never redrawn');
    assert.equal(after.color, '#8b5cf6');
    assert.deepEqual([after.topic, after.org], ['canvassing.changed', ORG]);
    assert.deepEqual(calls.slice(before).map((call) => `${call.method} ${call.path} ${call.query.ids || ''} ${call.query.bbox || ''}`.trim()), ['GET /doors d2'], 'only the named door is read again, not the area');
    if (process.env.CANVASSING_SHOTS) await page.screenshot({ path: `${process.env.CANVASSING_SHOTS}/phone-after.png` });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone: a door tapped while a dropped pin\'s sheet is open leaves no empty address sheet behind (GP-660)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await openCanvassing(browser, { width: 433, height: 870 });
    await mount(page);
    await page.evaluate(({ lat, lng }) => window.__fireMap('click', { latLng: new google.maps.LatLng(lat, lng) }), { lat: HERE.lat + .001, lng: HERE.lng });
    await page.waitForSelector('[data-cv-panel].is-inline.is-open .cv-outcome');
    // GP-662: the dropped pin's sheet is tall: its cap leaves only a strip of map (150px) above it, never 60% or 520px.
    const cap = await page.evaluate(() => { const el = document.querySelector('[data-cv-panel]'); el.style.height = '5000px'; const max = el.getBoundingClientRect().height; el.style.height = ''; return { max, app: document.querySelector('.cv-app').getBoundingClientRect().height }; });
    assert.ok(Math.abs(cap.max - Math.max(cap.app * .6, cap.app - 150)) <= 1, `inline sheet cap ${cap.max} of ${cap.app}`);
    // The test map does not pan, so the tall sheet covers d1: click the pin itself.
    await page.locator('.cv-pin[data-door-id=d1]').dispatchEvent('click');
    await page.waitForSelector('.cv-sheet-window[data-window-sheet=true] .cv-outcome');
    const under = await page.evaluate(() => { const el = document.querySelector('[data-cv-panel]'); return { hidden: el.hidden, open: el.classList.contains('is-open'), inline: el.classList.contains('is-inline'), hasPanel: document.querySelector('.cv-app').classList.contains('has-panel') }; });
    assert.deepEqual(under, { hidden: true, open: false, inline: false, hasPanel: false }, 'the pin\'s inline sheet is put away, not left open and empty under the window');
    await page.waitForTimeout(450);
    // Close the door's window: nothing of either sheet is left docked at the bottom.
    await page.locator('.cv-sheet-window [data-window-action=close]').click();
    await page.waitForFunction(() => !document.querySelector('.cv-sheet-window'));
    const left = await page.evaluate(() => { const el = document.querySelector('[data-cv-panel]'), box = el.getBoundingClientRect(); return { hidden: el.hidden, visible: !el.hidden && box.height > 0 && box.top < innerHeight }; });
    assert.deepEqual(left, { hidden: true, visible: false });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone: a door whose appointment was set at the door opens it in the lead\'s Schedule editor, and shows its new time once saved there (GP-683)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const appointment = { event_id: 'evt_1', project_id: 'p_appt', start_at: '2030-03-05T22:00:00Z', end_at: '2030-03-05T23:00:00Z', all_day: false, status: 'scheduled', title: 'Sales appointment' };
    const { page, errors, doors, calls } = await openCanvassing(browser, { width: 433, height: 870 }, { appointment });
    doors.set('d3', { ...doors.get('d3'), outcome_id: 'appointment_set', project_id: 'p_appt' });
    // The platform's project window, its Schedule tab and its editor: what the shortcut asks of them is recorded.
    await page.evaluate(() => {
      window.__opened = []; window.__edited = [];
      window.Portal.ProjectScheduleApp = { context: () => ({ mounted: true, projectId: 'p_appt' }), async editEvent(id){ window.__edited.push(id); return true; } };
      window.FirstMateProjectWindows = { open(project, options){ window.__opened.push([project.id, options.tab]); return { ready: Promise.resolve(), frame: { contentWindow: window } }; } };
    });
    await mount(page);
    await page.locator('.cv-pin[data-door-id=d3]').dispatchEvent('click');
    const card = page.locator('[data-cv-open-appointment]');
    await card.waitFor();
    const shown = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-cv-lead-row] .cv-lead-card')];
      const appt = document.querySelector('[data-cv-open-appointment]');
      return { order: cards.map((el) => el.querySelector('strong').textContent), sub: appt.querySelector('small').textContent, width: appt.getBoundingClientRect().width, overflow: appt.scrollWidth > appt.clientWidth + 1 };
    });
    assert.deepEqual(shown.order, ['Appointment', 'Open lead'], 'the appointment sits above the lead');
    assert.match(shown.sub, /Mar 5, 2030 · \d{1,2}:00/, `its date and time (${shown.sub})`);
    assert.ok(!shown.overflow && shown.width > 300, 'one card the sheet\'s width on a phone');
    await card.click();
    await page.waitForFunction(() => window.__edited.length === 1);
    assert.deepEqual(await page.evaluate(() => [window.__opened, window.__edited]), [[['p_appt', 'schedule']], ['evt_1']], 'the lead\'s window opens on Schedule and its editor on the event');
    // Saved there (moved): the project window relays the schedule's change; the door is read again and shows the new time.
    appointment.start_at = '2030-03-06T22:00:00Z';
    const reads = calls.filter((call) => call.path === '/doors/d3').length;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('fm:calendar:refresh')));
    await page.waitForFunction(() => /Mar 6, 2030/.test(document.querySelector('[data-cv-open-appointment] small')?.textContent || ''));
    assert.equal(calls.filter((call) => call.path === '/doors/d3').length, reads + 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone: the Filters sheet\'s pills are the shared select list, a bottom sheet, never the OS dropdown (GP-664)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors, calls } = await openCanvassing(browser, { width: 433, height: 870 });
    await mount(page);
    await page.locator('[data-cv-filter-open]').tap();
    await page.waitForSelector('[data-cv-filters-sheet] .cv-pill .fm-select-list-trigger');
    const pills = await page.evaluate(() => [...document.querySelectorAll('[data-cv-filters-sheet] .cv-pill[data-cv-pill]')].map((pill) => ({
      key: pill.dataset.cvPill, native: !!pill.querySelector('select:not([hidden])'), list: !!pill.querySelector('.fm-select-list-trigger')
    })));
    assert.ok(pills.length >= 2, 'the person and time pills are drawn');
    for (const pill of pills) assert.deepEqual(pill, { key: pill.key, native: false, list: true }, `${pill.key}: the select list, no visible native select`);
    const since = '[data-cv-filters-sheet] .cv-pill[data-cv-pill=since] .fm-select-list-trigger';
    await page.locator(since).tap();
    await page.waitForSelector('.fm-select-list-menu.sheet:not([hidden]) [role=option]');
    const before = calls.length;
    await page.locator('.fm-select-list-menu.sheet:not([hidden]) [role=option][data-value=today]').tap();
    await page.waitForFunction((selector) => /Today/.test(document.querySelector(selector)?.textContent || ''), since);
    assert.equal(await page.locator('.fm-select-list-menu.sheet:not([hidden])').count(), 0, 'the list closes once chosen');
    assert.ok(await page.locator('[data-cv-filters-sheet] .cv-pill[data-cv-pill=since]').evaluate((pill) => pill.classList.contains('is-on')), 'the pill shows the filter is on');
    await page.waitForTimeout(400);
    assert.ok(calls.slice(before).some((call) => call.path === '/doors' && call.query.since), 'the doors are read again with the time filter');
    // Another render keeps the enhanced pill (patch() leaves it alone) rather than drawing a native select again.
    await page.locator('[data-cv-filters-sheet] [data-cv-due]').tap();
    assert.equal(await page.locator('[data-cv-filters-sheet] .cv-pill select:not([hidden])').count(), 0);
    assert.equal(await page.locator('[data-cv-filters-sheet] .cv-pill[data-cv-pill=since] .fm-select-list').count(), 1);
    if (process.env.CANVASSING_SHOTS) await page.screenshot({ path: `${process.env.CANVASSING_SHOTS}/phone-filters.png` });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: the doors in view grouped by outcome in the floating tray, outcome chips filter, the sheet slides in as a panel, a tap on the map drops a draggable pin', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors, calls } = await openCanvassing(browser, { width: 1280, height: 800 });
    await mount(page);
    await page.waitForFunction(() => document.querySelectorAll('.cv-list .cv-row').length === 3);
    const head = await page.locator('[data-cv-count]').innerText();
    assert.equal(head, '3 doors in view');
    assert.equal(await page.locator('[data-cv-territories]').isVisible(), true, 'managers get the territory tools');
    assert.equal(await page.locator('[data-cv-settings]').isVisible(), true, 'configurers get settings');

    // The outcomes are chips with their counts; a chip shows only its doors (on the map and in the list), again shows all.
    const chips = await page.evaluate(() => [...document.querySelectorAll('[data-cv-chip]')].map((chip) => chip.innerText.replace(/\s+/g, ' ').trim()));
    assert.deepEqual(chips, ['Not home 1', 'Not interested 0', 'Follow up 0', 'Appointment set 0', 'Do not knock 0', 'Not knocked 2']);
    await page.click('[data-cv-chip=not_home]');
    await page.waitForFunction(() => document.querySelectorAll('.cv-list .cv-row').length === 1 && document.querySelectorAll('.cv-pin[data-door-id]').length === 1);
    assert.equal(await page.locator('[data-cv-count]').innerText(), '1 of 3 doors in view');
    await page.click('[data-cv-chip=not_home]');
    await page.waitForFunction(() => document.querySelectorAll('.cv-list .cv-row').length === 3 && document.querySelectorAll('.cv-pin[data-door-id]').length === 3);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.cv-group-title')].map((el) => el.textContent)), ['Not home', 'Not knocked'], 'grouped by outcome, in the outcomes\' order');

    await page.click('.cv-row[data-door=d2]');
    await page.waitForSelector('.cv-panel.is-open .cv-outcome');
    await page.waitForTimeout(400); // it slides in
    const panel = await page.evaluate(() => {
      const box = document.querySelector('.cv-panel').getBoundingClientRect();
      return { left: Math.round(box.left), width: Math.round(box.width), sheetWindow: !!document.querySelector('.cv-sheet-window'), title: document.querySelector('[data-cv-address]').textContent };
    });
    assert.deepEqual(panel, { left: 876, width: 392, sheetWindow: false, title: '102 Elm St, Dallas, TX' });
    // Name, phone and note: the phone field shows on a desktop (a phone-only map button once hid it), and a number that
    // is not complete stops the knock with a message instead of saving it (GP-640).
    await page.click('[data-cv-info-toggle]');
    await page.waitForFunction(() => document.querySelector('[data-cv-phone]')?.getBoundingClientRect().height > 20);
    await page.fill('[data-cv-phone]', '555 12');
    await page.click('.cv-outcome[data-cv-outcome=follow_up]');
    await page.waitForSelector('[data-cv-info-error]:not([hidden])');
    assert.equal(calls.filter((call) => call.path === '/knocks').length, 0, 'an incomplete phone number records nothing');
    await page.fill('[data-cv-phone]', '');
    await page.click('.cv-outcome[data-cv-outcome=follow_up]');
    await page.waitForSelector('[data-cv-promote]');
    assert.equal(calls.filter((call) => call.path === '/knocks').length, 1);
    await page.waitForSelector('.cv-group[data-key="g:follow_up"] .cv-row[data-door=d2]');

    // Only the first door opened is a history step: another door replaces it, so a close never walks back through
    // every door opened before (GP-640).
    await page.click('.cv-row[data-door=d1]');
    await page.waitForFunction(() => document.querySelector('[data-cv-address]')?.textContent?.startsWith('101'));
    assert.deepEqual(await page.evaluate(() => window.__nav.filter(([, door]) => door !== undefined)), [['push', 'd2'], ['replace', 'd1']]);

    // A tap on an empty spot: a new door whose address comes from Google's geocoder; its knock sends the door.
    await page.evaluate(({ lat, lng }) => window.__fireMap('click', { latLng: new google.maps.LatLng(lat, lng) }), { lat: HERE.lat + .001, lng: HERE.lng });
    await page.waitForFunction(() => document.querySelector('[data-cv-address]')?.textContent === '1 Draft Way, Dallas, TX');
    assert.equal(await page.locator('.cv-draft').count(), 1, 'a pin drops where the map was clicked');
    assert.match(await page.locator('[data-cv-sub]').innerText(), /Drag the pin onto the right house/);
    assert.deepEqual((await page.evaluate(() => window.__nav)).at(-1), ['close', null], 'a new pin takes the open door out of the route');
    // Closing the new door takes its pin away.
    await page.click('[data-cv-panel-close]');
    await page.waitForFunction(() => !document.querySelector('.cv-draft') || document.querySelector('.cv-draft').classList.contains('is-leaving'));
    if (process.env.CANVASSING_SHOTS) await page.screenshot({ path: `${process.env.CANVASSING_SHOTS}/desktop.png` });

    // Territories (GP-655): the eye beside a territory's edit button takes its outline off this device's map and puts it
    // back; nothing is sent to the server, and the choice is kept in browser storage.
    const outlined = () => page.evaluate(() => window.__shapes.filter((s) => s.options.paths?.length === 4 && s.options.map).length);
    await page.click('[data-cv-territories]');
    await page.waitForSelector('[data-cv-territory-visible="t1"]');
    assert.equal(await page.getAttribute('[data-cv-territory-visible="t1"]', 'aria-pressed'), 'true');
    assert.equal(await outlined(), 1);
    const writes = calls.filter((call) => call.method !== 'GET').length;
    await page.click('[data-cv-territory-visible="t1"]');
    assert.equal(await page.getAttribute('[data-cv-territory-visible="t1"]', 'aria-pressed'), 'false');
    assert.equal(await page.locator('[data-cv-territory-visible="t1"] .fa-eye-slash').count(), 1);
    assert.equal(await outlined(), 0, 'a hidden territory is taken off the map');
    assert.deepEqual(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('fm_canvassing_hidden_territories_v1:')).map(([, value]) => value)), ['["t1"]']);
    await page.click('[data-cv-territory-visible="t1"]');
    assert.equal(await outlined(), 1, 'and put back');
    assert.equal(calls.filter((call) => call.method !== 'GET').length, writes, 'showing or hiding writes nothing');

    // The editor: every section title stands clear of its content (the colour swatches' rings overlapped "Colour").
    await page.click('[data-cv-territory-edit="t1"]');
    await page.waitForSelector('[data-cv-territory-form] .cv-swatch-pick');
    const overlaps = await page.evaluate(() => [...document.querySelectorAll('[data-cv-territory-form] .cv-field')].map((field) => {
      const title = field.querySelector(':scope>legend,:scope>span').getBoundingClientRect();
      const content = field.querySelector(':scope>input,:scope>div,:scope>select');
      const ring = content.classList.contains('cv-swatches') ? 4 : 0; // the checked swatch's box-shadow ring
      const top = Math.min(...[content, ...content.querySelectorAll('span,label')].map((el) => el.getBoundingClientRect().top - (el.matches('.cv-swatch-pick span') ? ring : 0)));
      return { title: field.querySelector(':scope>legend,:scope>span').textContent, gap: Math.round(top - title.bottom) };
    }).filter((entry) => entry.gap < 4));
    assert.deepEqual(overlaps, [], 'each title has at least 4px before its content');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: the docked assistant floats over the map beside the tray, and everything on that side moves over (GP-809)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await openCanvassing(browser, { width: 1600, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mount(page);
    await page.waitForSelector('.cv-list .cv-row[data-door=d2]');
    // What platform-assistant.js (placeFloating) looks for, and what it sets.
    assert.equal(await page.locator('.cv-app[data-fma-dock-edge="float"] > .cv-tray[data-fma-dock-match]').count(), 1);
    const dock = (left, right) => page.evaluate(([left, right]) => {
      const root = document.querySelector('.cv-app');
      root.style.setProperty('--fma-dock-inset-left', `${left}px`); root.style.setProperty('--fma-dock-inset-right', `${right}px`);
      window.dispatchEvent(new CustomEvent('fm:assistant:dock-column'));
      const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(1600 - r.right) }; };
      return { tray: box('.cv-tray').left, reopen: getComputedStyle(document.querySelector('.cv-reopen')).left, controls: box('.cv-controls').right, locate: box('.cv-locate').right, panel: document.querySelector('.cv-panel.is-open') ? box('.cv-panel').right : null };
    }, [left, right]);
    assert.deepEqual(await dock(0, 0), { tray: 12, reopen: '12px', controls: 12, locate: 12, panel: null });
    assert.deepEqual(await dock(412, 0), { tray: 424, reopen: '424px', controls: 12, locate: 12, panel: null });
    assert.deepEqual(await dock(0, 412), { tray: 12, reopen: '12px', controls: 424, locate: 424, panel: null });
    await page.click('.cv-row[data-door=d2]');
    await page.waitForSelector('.cv-panel.is-open .cv-outcome');
    assert.deepEqual(await dock(0, 412), { tray: 12, reopen: '12px', controls: 828, locate: 828, panel: 424 }, 'a door\'s panel opens beside the assistant');
    assert.deepEqual(await dock(0, 0), { tray: 12, reopen: '12px', controls: 416, locate: 416, panel: 12 }, 'and goes back when it closes');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone: a door-knocking list — Lists button, list mode on the map, Next door, a knock ticks it off, skip, realtime patches, leave', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const shots = process.env.CANVASSING_SHOTS;
  try {
    const { page, errors, calls, lists } = await openCanvassing(browser, { width: 390, height: 844 }, { lists: true });
    await mount(page);
    await page.waitForFunction(() => !document.querySelector('[data-cv-lists]').hidden);
    assert.equal(await page.locator('[data-cv-lists-badge]').innerText(), '1', 'one list with doors left');
    assert.ok(calls.some((call) => call.path === '/door-lists' && call.query.mine === '1' && call.query.branch_id === 'default'), 'the person\'s lists are read with mine=1');

    await page.locator('[data-cv-lists]').tap();
    await page.waitForSelector('.cv-sheet-window .cv-dl-row');
    const row = await page.locator('.cv-dl-row').innerText();
    assert.match(row, /Elm Street leads/);
    assert.match(row, /1 of 3 knocked/);
    if (shots) { await page.waitForTimeout(450); await page.screenshot({ path: `${shots}/phone-lists.png` }); }

    await page.locator('.cv-dl-row').tap();
    await page.waitForSelector('[data-cv-dl-bar]:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('.cv-sheet-window'));
    const mode = await page.evaluate(() => ({
      route: window.__route.door_list,
      bar: document.querySelector('[data-cv-dl-bar]').innerText.replace(/\s+/g, ' ').trim(),
      pins: [...document.querySelectorAll('.cv-pin')].map((pin) => [pin.dataset.doorId, ['pending', 'knocked', 'skipped'].find((s) => pin.classList.contains(`is-list-${s}`)) || '', pin.querySelector('.cv-pin-n')?.textContent || '']).sort()
    }));
    assert.equal(mode.route, 'dl1', 'the list is in the route');
    assert.match(mode.bar, /Elm Street leads 1 of 3 knocked · 2 left Next door/);
    assert.deepEqual(mode.pins, [['d1', 'pending', '2'], ['d2', '', ''], ['d3', 'knocked', '✓'], ['d4', 'pending', '3']], 'the list\'s doors are marked, the far one too');
    if (shots) await page.screenshot({ path: `${shots}/phone-list-mode.png` });

    // Next door: the first door still to knock in walking order (d1), with the lead it is for.
    await page.locator('[data-cv-dl-next]').tap();
    await page.waitForSelector('.cv-sheet-window [data-cv-list-entry]:not([hidden])');
    await page.waitForTimeout(450);
    const sheet = await page.evaluate(() => ({
      address: document.querySelector('[data-cv-address]').textContent,
      entry: document.querySelector('[data-cv-list-entry]').innerText.replace(/\s+/g, ' ').trim(),
      chip: document.querySelector('[data-cv-lead-chip]')?.textContent.trim(),
      door: window.__route.door
    }));
    assert.equal(sheet.address, '101 Elm St, Dallas, TX');
    assert.match(sheet.entry, /#2 on Elm Street leads To knock Skip this door/);
    assert.equal(sheet.chip, 'Lead · Smith roof');
    assert.equal(sheet.door, 'd1');
    if (shots) await page.screenshot({ path: `${shots}/phone-list-sheet.png` });

    // A knock sends the list and ticks the door off at once.
    await page.locator('.cv-outcome[data-cv-outcome=not_home]').tap();
    await page.waitForFunction(() => /2 of 3 knocked · 1 left/.test(document.querySelector('[data-cv-dl-progress]').textContent));
    const knock = calls.filter((call) => call.path === '/knocks').at(-1);
    assert.equal(knock.body.list_id, 'dl1');
    assert.equal(knock.body.door_id, 'd1');
    assert.equal(await page.locator('.cv-pin[data-door-id=d1] .cv-pin-n').textContent(), '✓');
    assert.match(await page.locator('[data-cv-list-entry]').innerText(), /Knocked/);

    // Next door from the sheet: d4 (far away), then skip it.
    await page.locator('[data-cv-list-next]').tap();
    await page.waitForFunction(() => window.__route.door === 'd4' && /#3 on/.test(document.querySelector('[data-cv-list-entry]')?.textContent || ''));
    await page.locator('[data-cv-list-state=skipped]').tap();
    await page.waitForSelector('[data-cv-list-state=pending]');
    const skip = calls.filter((call) => call.method === 'PATCH').at(-1);
    assert.deepEqual([skip.path, skip.body.state, skip.body.branch_id], ['/door-lists/dl1/entries/d4', 'skipped', 'default']);
    assert.match(await page.locator('[data-cv-dl-progress]').textContent(), /2 of 3 knocked · Done/);
    assert.equal(await page.locator('[data-cv-dl-next]').isDisabled(), true, 'nothing left to knock');
    assert.ok(await page.locator('.cv-pin[data-door-id=d4]').evaluate((pin) => pin.classList.contains('is-list-skipped')));

    // Realtime: a manager puts d4 back. One read of the list; pins and the bar are patched, never redrawn.
    await page.evaluate(() => { for (const pin of document.querySelectorAll('.cv-pin')) pin.__kept = true; document.querySelector('[data-cv-dl-bar]').__kept = true; });
    lists.entries.find((entry) => entry.door_id === 'd4').state = 'pending';
    const before = calls.length;
    await page.evaluate(() => window.__realtime.handler({ topic: 'canvassing.changed', payload: { branch_id: 'default', door_ids: [], list_ids: ['dl1'] } }));
    await page.waitForFunction(() => document.querySelector('.cv-pin[data-door-id=d4]').classList.contains('is-list-pending'));
    await page.waitForFunction(() => /1 left/.test(document.querySelector('[data-cv-dl-progress]').textContent));
    const patched = await page.evaluate(() => ({ kept: [...document.querySelectorAll('.cv-pin')].every((pin) => pin.__kept), bar: !!document.querySelector('[data-cv-dl-bar]').__kept, put: document.querySelector('[data-cv-list-state]')?.dataset.cvListState }));
    assert.deepEqual(patched, { kept: true, bar: true, put: 'skipped' }, 'patched in place; the open sheet follows');
    assert.deepEqual(calls.slice(before).map((call) => `${call.method} ${call.path}`).sort(), ['GET /door-lists', 'GET /door-lists/dl1'], 'the list is read again, not the area');

    // Leave: the marks go and the route forgets the list. The event (the CRM's handler) opens it again.
    await page.evaluate(() => window.__handle && window.FirstMateCanvassing.app().leaveDoorList());
    await page.waitForSelector('[data-cv-dl-bar]', { state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__route.door_list), undefined);
    assert.equal(await page.locator('.cv-pin.is-listed').count(), 0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('fm:canvassing:open-door-list', { detail: { id: 'dl1' } })));
    await page.waitForSelector('[data-cv-dl-bar]:not([hidden])');
    assert.equal(await page.evaluate(() => window.__route.door_list), 'dl1');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: a list in the route opens in list mode on mount, the side list shows its doors in walking order', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await openCanvassing(browser, { width: 1280, height: 800 }, { lists: true });
    await page.evaluate(() => { window.__route.door_list = 'dl1'; window.__handle = window.__registered.mount({ roots: { main: document.getElementById('canvassingRoot') } }); });
    await page.waitForSelector('[data-cv-dl-bar]:not([hidden])', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('.cv-dl-door').length === 3);
    const side = await page.evaluate(() => ({
      head: document.querySelector('[data-cv-count]').textContent,
      rows: [...document.querySelectorAll('.cv-list .cv-row')].map((row) => `${row.dataset.door} ${row.innerText.replace(/\s+/g, ' ').trim()}`)
    }));
    assert.equal(side.head, 'Elm Street leads · 1 of 3 knocked');
    assert.deepEqual(side.rows, [
      'd3 Lee gutters 103 Elm St · Not home',
      'd1 2 Smith roof 101 Elm St · To knock',
      'd4 3 Jones siding 350 Elm St · To knock'
    ]);
    await page.click('.cv-row[data-door=d4]');
    await page.waitForSelector('.cv-panel.is-open [data-cv-list-state=skipped]');
    if (process.env.CANVASSING_SHOTS) await page.screenshot({ path: `${process.env.CANVASSING_SHOTS}/desktop-list-mode.png` });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('settings: each outcome is one line with tags; drag the grip or arrow keys to reorder, icon menu, ⋯ Delete, behaviour and own tags, appointment types (GP-656, GP-661)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors, calls } = await openCanvassing(browser, { width: 1280, height: 800 });
    await page.evaluate(() => {
      window.PlatformAPI = window.PlatformAPI || {};
      window.PlatformAPI.appointments = { catalog: async () => ({ catalog: { presets: [{ id: 'sales_appointment', label: 'Sales appointment' }, { id: 'roof_replacement', label: 'Roof replacement' }] } }) };
    });
    await mount(page);
    await page.click('[data-cv-settings]');
    await page.waitForSelector('.cv-panel.is-open [data-cv-settings-form] [data-cv-type]');
    await page.waitForFunction(() => !document.querySelector('.cv-panel').getAnimations({ subtree: false }).length && getComputedStyle(document.querySelector('.cv-panel')).transform === 'none');
    const drawn = await page.evaluate(() => ({
      toggle: !!document.querySelector('[data-cv-enabled]'),
      rows: [...document.querySelectorAll('[data-cv-row]')].map((li) => li.querySelector('[data-cv-k=label]').value),
      line: [...document.querySelector('[data-cv-row] .cv-oe-line').children].map((el) => el.dataset.cvK || el.dataset.cvMenuOpen || el.querySelector('[data-cv-k]')?.dataset.cvK),
      grip: getComputedStyle(document.querySelector('[data-cv-grip]')).touchAction,
      tags: [...document.querySelectorAll('[data-cv-row]')[3].querySelectorAll('.cv-oe-tag.is-behaviour')].map((tag) => tag.textContent.trim()),
      select: document.querySelectorAll('[data-cv-settings-form] select').length,
      picked: [...document.querySelectorAll('[data-cv-type]')].map((chip) => [chip.dataset.cvType, chip.getAttribute('aria-pressed')]),
      apptNote: document.querySelectorAll('[data-cv-appts] p').length,
      tip: document.querySelector('[data-cv-appts] h3 [data-cv-types-tip]')?.getAttribute('aria-label') || ''
    }));
    // GP-661: picked is allowed; the default (the sales types, resolved by the server) shows picked, and the heading
    // carries a tip instead of a disclaimer line.
    assert.deepEqual(drawn.picked, [['sales_appointment', 'true'], ['roof_replacement', 'false']]);
    assert.equal(drawn.apptNote, 0, 'no disclaimer line under the heading');
    assert.match(drawn.tip, /book from a door/);
    assert.equal(drawn.toggle, false, 'no branch switch: the app flag is the switch');
    assert.deepEqual(drawn.rows, ['Not home', 'Not interested', 'Follow up', 'Appointment set', 'Do not knock']);
    assert.deepEqual(drawn.line, ['label', 'color', 'icon', 'more'], 'label, colour, icon and ⋯ on one line');
    assert.equal(drawn.grip, 'none', 'the grip takes the touch, not the scroll');
    assert.deepEqual(drawn.tags, ['Conversation', 'Can become a lead', 'Requires appointment']);
    assert.equal(drawn.select, 0, 'the icon is a menu, not a select');

    // Drag Not home (mouse on the grip) below Follow up; then Up arrow on the focused grip moves Do not knock up one.
    const grip = await page.locator('[data-cv-grip]').first().boundingBox();
    const target = await page.locator('[data-cv-row]').nth(2).boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + (target.y + target.height / 2 + 8 - grip.y - grip.height / 2) * i / 12);
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('[data-cv-row] [data-cv-k=label]').value === 'Not interested' && !document.querySelector('.cv-oe.is-dropping'), null, { timeout: 4000 })
      .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await page.evaluate(() => ({ rows: [...document.querySelectorAll('[data-cv-row]')].map((li) => [li.querySelector('[data-cv-k=label]').value, li.className, li.style.translate]) })))} grip=${JSON.stringify(grip)} target=${JSON.stringify(target)}`); });
    await page.locator('[data-cv-grip]').last().focus();
    await page.keyboard.press('ArrowUp');

    // Icon menu on the first row; ⋯ Delete on Appointment set (now last); tags on Not home.
    await page.locator('[data-cv-menu-open=icon]').first().click();
    await page.click('[data-cv-menu] [data-cv-pick-icon="fa-star"]');
    await page.locator('[data-cv-row]').nth(4).locator('[data-cv-menu-open=more]').click();
    await page.click('[data-cv-menu] [data-cv-remove]');
    const notHome = page.locator('[data-cv-row]').nth(2);
    await notHome.locator('[data-cv-menu-open=tags]').click();
    await page.click('[data-cv-menu] [data-cv-tag-on=do_not_knock]');
    await notHome.locator('[data-cv-menu-open=tags]').click();
    await page.fill('[data-cv-menu] [data-cv-tag-new]', '  Flyer   left ');
    await page.keyboard.press('Enter');
    await page.locator('[data-cv-row]').nth(0).locator('[data-cv-tag-off=contact]').click();
    // None picked is refused in the form (a door always has a type to book); picking another saves just that one.
    await page.click('[data-cv-type=sales_appointment]');
    await page.click('[data-cv-settings-form] [type=submit]');
    await page.waitForSelector('[data-cv-types-note]');
    assert.equal(calls.some((call) => call.method === 'PUT' && call.path === '/config'), false, 'nothing saved with no type picked');
    await page.click('[data-cv-type=roof_replacement]');
    assert.equal(await page.locator('[data-cv-types-note]').count(), 0);
    await page.click('[data-cv-settings-form] [type=submit]');
    await page.waitForFunction(() => !document.querySelector('.cv-panel.is-open [data-cv-settings-form]'));
    const put = calls.find((call) => call.method === 'PUT' && call.path === '/config');
    assert.ok(put, 'settings saved with PUT /config');
    assert.equal('enabled' in put.body, false);
    assert.deepEqual(put.body.appointment_type_ids, ['roof_replacement']);
    assert.deepEqual(put.body.outcomes.map((o) => [o.id, o.order]), [['not_interested', 10], ['follow_up', 20], ['not_home', 30], ['do_not_knock', 40]]);
    const saved = Object.fromEntries(put.body.outcomes.map((o) => [o.id, o]));
    assert.equal(saved.not_interested.icon, 'fa-star');
    assert.equal(saved.not_interested.contact, false);
    assert.deepEqual([saved.not_home.do_not_knock, saved.not_home.tags], [true, ['Flyer left']]);
    assert.equal('tags' in saved.follow_up, false, 'no own tags: none sent');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
