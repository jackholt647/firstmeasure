import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The Photos app and its widgets (docs/architecture/feed-views.md, "The Photos app" and "Widgets"; GP-800): a thin host of
// the kinds' own drawing. Every answer is made up here. node --test tests/photos-app-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), ORIGIN = 'http://photos.test', SHOTS = process.env.PHOTOS_SCREENSHOTS || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const all = (...rules) => ({ match: 'all', rules }), app = 'portal.photos_feed';
const kind = (id, label, icon, layouts, more = {}) => ({ id, label, term: '', one: { label }, icon, layouts, usual_layouts: layouts, own_layouts: layouts.map((l) => ({ id: l, label: l, icon, sizes: l === 'mosaic' })), app, group_by: '', quick: [], card: null, start: null, row_keys: null, rowless: false, paged: true, movable: '', opens: 'own', subject: '', client: `view-kinds/${id}.js`, ...more });
const NO_SATELLITE = { field: 'satellite', operator: 'equals', value: false };
const KINDS = [kind('photos', 'Photos', 'fa-images', ['mosaic', 'list'], { start: { filter: all(NO_SATELLITE), sort: [{ key: 'at', dir: 'desc' }] }, quick: ['person_id', 'at'] }), kind('activity', 'Activity', 'fa-bolt', ['list']), kind('team', 'Team', 'fa-users', ['list'])];
const VIEWS = [{ id: 'v_roofs', name: 'Roofs', collection: 'photos', definition: { layout: 'mosaic', layouts: ['mosaic', 'list'], filter: all(NO_SATELLITE, { field: 'tags', operator: 'contains', value: 'roof' }), quick: ['person_id'], segments: [] }, visibility: 'private', owner_user_id: 'me', editable: true }];
const FIELDS = { photos: [{ key: 'person_id', label: 'Person', type: 'select', options: [{ value: 'sam', label: 'Sam' }, { value: 'ana', label: 'Ana' }] }, { key: 'tags', label: 'Tags', type: 'tags', options: [] }, { key: 'at', label: 'Taken', type: 'date' }], activity: [{ key: 'actor_id', label: 'Person', type: 'select', options: [{ value: 'sam', label: 'Sam' }] }], team: [] };
const PHOTOS = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, media_id: `p${i}`, at: new Date(Date.UTC(2026, 11, 20 - (i >> 3), 15, i % 8)).toISOString(), kind: i === 3 ? 'video' : 'photo', width: i % 3 ? 1600 : 900, height: 1200, person_id: i % 2 ? 'sam' : 'ana', person_name: i % 2 ? 'Sam' : 'Ana', project_id: 'oak', project_title: 'Oak Street', title: `Photo ${i}`, tags: [] }));
const EVENTS = Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, at: new Date(Date.UTC(2026, 11, 20, 15, i)).toISOString(), type: 'payment.received', category: 'money', actor_id: 'sam', actor_name: 'Sam', project_id: 'oak', project_title: 'Oak Street', count: 1, items: [] }));

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

const SCRIPTS = ['platform-api/platform-api', 'platform-ui/platform-ui', 'platform-dashboard/dashboard', 'view-kinds/view-kinds', 'apps/crm/kinds', 'apps/photos/app'];
/** The page around it: the apps runtime and the address, as small as they can be. */
const SHELL = `window.__APP={orgId:'org_t',userOrgId:'org_t',userId:'me'};window.__routes=[];
let route=Object.fromEntries(new URLSearchParams(location.search));const handlers=[];const set=(patch)=>{route=Object.fromEntries(Object.entries({...route,...patch}).filter(([,v])=>v!=null));window.__routes.push({...route})};
window.__go=(patch)=>{set(patch);for(const h of handlers)h.apply(route)};
window.Portal={tabs:{list:()=>[{id:'photos_feed'}]},navigation:{read:()=>route,push:set,replace:set,navigate:set,registerHandler(n,h){handlers.push(h);return()=>{}}},assistantContext:{set(id,read){window.__detail=read;return()=>{}}},modules:{request:{openProject:(p,o)=>{window.__project=[p.id,o?.tab||'']}}}};
window.PlatformAssistant={provideContext(key,read){window.__screen=read;return()=>{}},watchTurns(fn){window.__turn=fn;return()=>{}}};
window.PlatformRealtime={subscribe(org,topic,fn){window.__shown=fn;return()=>{}}};
window.FirstMatePhotoViewer={open:(o)=>{window.__photo=o}};
window.FirstMateEmbeddableApps={registerApp(def){window.__app=def},async ensureFiles(files){for(const f of files){if([...document.scripts].some(s=>new URL(s.src||'about:blank').pathname===f))continue;await new Promise((ok,no)=>{const s=document.createElement('script');s.src=f;s.onload=ok;s.onerror=no;document.head.append(s)})}}};`;

async function open(viewport, query = '', mount = true) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', locale: 'en-US' }), asked = [], errors = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url()), send = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/photos.html') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#d93025;--primary-rgb:217,48,37}*{box-sizing:border-box}body{margin:0;font:14px sans-serif}#app{height:100vh}</style></head><body><div id="app"></div><script>${SHELL}</script>${SCRIPTS.map((s) => `<script src="/libraries/${s}.js"></script>`).join('')}</body></html>` });
    if (url.pathname.endsWith('/meta')) return send({ ok: true, user_id: 'me', collections: KINDS, can_share_views: true, sources: [], outcomes: [], capabilities: {} });
    if (url.pathname.endsWith('/views')) return send({ ok: true, views: VIEWS });
    const read = url.pathname.match(/\/kinds\/(\w+)\/query$/);
    if (read) {
      const body = JSON.parse(request.postData()); asked.push({ kind: read[1], ...body });
      const people = (body.definition?.filter?.rules || []).flatMap((r) => r.rules || [r]).filter((r) => r.field === 'person_id').map((r) => [r.value].flat()).flat();
      const rows = read[1] === 'photos' ? PHOTOS.filter((p) => !people.length || people.includes(p.person_id)) : read[1] === 'activity' ? EVENTS : [];
      return send({ ok: true, rows: rows.slice(0, body.limit), next: '', total: null, fields: FIELDS[read[1]], fields_key: 'f', segments: {} });
    }
    if (/\/media\//.test(url.pathname)) return route.fulfill({ contentType: 'image/png', body: PNG });
    if (url.pathname.startsWith('/v1/')) return send({ ok: true });
    try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.goto(`${ORIGIN}/photos.html?tab=photos_feed${query}`);
  if (mount) await page.evaluate(() => { window.__handle = window.__app.mount({ root: document.getElementById('app'), orgId: 'org_t' }); });
  return { page, asked, errors, close: () => context.close(), shot: async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } } };
}
const names = (page) => page.locator('.crm-rail-item .crm-rail-name').evaluateAll((els) => els.map((el) => el.textContent.trim()));

test('the three views are a menu; a person is one tap; the address keeps it; a photo opens with its neighbours', async () => {
  for (const viewport of [{ width: 1300, height: 800 }, { width: 390, height: 844 }]) {
    const { page, asked, errors, shot, close } = await open(viewport);
    await page.waitForSelector('.vkp-photo');
    // A kind nobody shared a view of is there as it starts; one's own view is beside it, never in its place.
    assert.deepEqual(await names(page), ['Photos', 'Activity', 'Team', 'Roofs']);
    await page.evaluate(() => window.FirstMatePhotosApp.open({ kind: 'photos', person: 'sam' }));
    await page.waitForFunction(() => document.querySelector('.vkp-photo[data-photo=p1]') && !document.querySelector('.vkp-photo[data-photo=p0]'));
    assert.deepEqual(asked.at(-1).definition.filter.rules.slice(0, 1), [NO_SATELLITE], 'the view keeps its own filter');
    await page.locator('.vkp-photo[data-photo=p3]').click();
    assert.deepEqual(await page.evaluate(() => [window.__photo.id, window.__photo.items.length]), ['p3', 20]);
    await page.evaluate(() => window.FirstMatePhotosApp.open({ kind: 'activity' }));
    await page.waitForSelector('.vka-item');
    assert.equal(await page.evaluate(() => window.__routes.at(-1).photosView), 'activity');
    assert.deepEqual(await page.evaluate(() => window.__detail()), { kind: 'activity', view_name: 'Activity' });
    await shot(`app-${viewport.width}`);
    assert.deepEqual(errors, []); await close();
  }
});

test('links the Feed made still open: posts, a person\'s activity', async () => {
  for (const [query, selector, kindId] of [['&feedDensity=posts', '.fmvk-team', 'team'], ['&user=sam&userTab=activity', '.fmvk-activity', 'activity']]) {
    const { page, asked, errors, close } = await open({ width: 1200, height: 800 }, query);
    await page.waitForSelector(selector);
    await page.waitForFunction(() => window.__routes.length);
    const route = await page.evaluate(() => window.__routes.at(-1));
    assert.equal(route.photosView, kindId); assert.ok(!route.feedDensity && !route.userTab, 'the address says it in its own words');
    if (route.user) { await page.waitForFunction(() => true); assert.equal(route.user, 'sam'); }
    assert.ok(asked.some((body) => body.kind === kindId)); assert.deepEqual(errors, []); await close();
  }
});

test('a link or the assistant narrows a view in the search box and the filters, where it can be taken off', async () => {
  const { page, asked, errors, close } = await open({ width: 1200, height: 800 });
  await page.waitForSelector('.vkp-photo');
  await page.evaluate(() => window.__go({ tab: 'photos_feed', photosView: 'photos', photosFind: 'Oak Street', photosWhen: 'week' }));
  await page.waitForFunction(() => document.querySelector('.crm-search input')?.value === 'Oak Street' && document.querySelector('[data-quick="at"][aria-pressed="true"]'));
  await page.waitForTimeout(400);
  assert.equal(asked.at(-1).search, 'Oak Street');
  assert.ok(JSON.stringify(asked.at(-1).definition.filter).includes('now-7d'), 'the last 7 days is a condition');
  // Typed over, the address no longer names what the link asked for.
  await page.locator('.crm-search input').fill('');
  await page.waitForFunction(() => { const route = window.__routes.at(-1); return !route.photosFind && !route.photosWhen; });
  assert.deepEqual(errors, []); await close();
});

test('the assistant knows the view on screen and changes it there; nothing is saved', async () => {
  const { page, errors, close } = await open({ width: 1200, height: 800 });
  await page.waitForSelector('.vkp-photo');
  const screen = await page.evaluate(() => window.__screen());
  assert.equal(screen.collection, 'photos'); assert.equal(screen.view_id, undefined, 'the kind as it starts is not a saved view'); assert.equal(screen.unsaved_changes, false);
  const show = (page_, render) => page.evaluate(([to, r]) => window.__shown({ payload: { page: to, render: r } }), [page_, render]);
  const sams = { type: 'crm_view', collection: 'photos', definition: { layout: 'list', filter: all({ field: 'person_id', operator: 'in', value: ['sam'] }) } };
  await show('another-page', sams); await page.waitForTimeout(150);
  assert.equal(await page.locator('.vkp-line,.vkp-photo.is-line').count(), 0, 'another page is not this one');
  await show(screen.page, sams);
  await page.waitForFunction(() => document.querySelector('.vkp-line,.vkp-photo.is-line') && !document.querySelector('[data-photo=p0]'));
  const changed = await page.evaluate(() => window.__screen());
  assert.equal(changed.unsaved_changes, true); assert.equal(changed.definition.layout, 'list');
  await show(screen.page, { type: 'crm_view', collection: 'activity', definition: { filter: all() } });
  await page.waitForSelector('.vka-item');
  assert.deepEqual(errors, []); await close();
});

test('widgets: a Photos tile is filled exactly at any size, narrowed by its dashboard, and opens whole', async () => {
  const { page, asked, errors, shot, close } = await open({ width: 1700, height: 1000 }, '', false);
  const boxes = await page.evaluate(async () => {
    const D = window.FirstMateDashboard; await D.pool.load(['photos', 'activity', 'team_posts']);
    const app = document.getElementById('app'), sizes = [[1600, 420, 6], [1600, 330, 12], [700, 300, 12], [900, 700, 6]];
    app.style.cssText = 'height:auto';
    const dashes = sizes.map(([width, height, span], i) => {
      const frame = document.createElement('div'), root = document.createElement('div'); frame.style.cssText = `width:${width}px;height:${height}px;overflow:auto;margin:8px`; frame.append(root); app.append(frame);
      const widgets = [{ id: 'a', kind: 'photos', span }, ...(span === 6 ? [{ id: 'b', kind: 'activity', span: 6 }] : [])];
      return D.mount(root, { host: 'stats', scope: () => ({ organization: 'org_t', ...(i === 1 ? { project: 'oak', assignee: 'sam', period: { from: '2026-12-01', through: '2026-12-31' } } : {}) }), widgets: () => widgets, onChange(){}, frame: () => frame });
    });
    const chat = document.createElement('div'); chat.style.width = '320px'; app.append(chat); D.tile(chat, { kind: D.pool.get('photos'), widget: { id: 'c', kind: 'photos', options: {} }, scope: { organization: 'org_t' }, context: {} });
    window.__dashes = dashes; const started = Date.now();
    while (document.querySelectorAll('.fmv-tile .vkp-photo').length < 5 || Date.now() - started < 1200) await new Promise((ok) => setTimeout(ok, 50));
    return [...document.querySelectorAll('.fmv-tile .fmvk-photos .fmvk-scroll')].map((scroll) => { const r = scroll.getBoundingClientRect(), rows = Object.values(Object.groupBy([...scroll.querySelectorAll('.vkp-photo')].map((el) => el.getBoundingClientRect()), (b) => Math.round(b.top))); return { natural: !!scroll.closest('.is-natural'), rows: rows.length, below: Math.round(r.bottom - Math.max(...rows.flat().map((b) => b.bottom))), right: rows.map((row) => Math.round(r.right - Math.max(...row.map((b) => b.right)))) }; });
  });
  assert.equal(boxes.length, 5);
  for (const box of boxes) { assert.ok(box.rows >= 1); assert.ok(Math.abs(box.below) <= 1, JSON.stringify(box)); assert.ok(box.right.every((gap) => Math.abs(gap) <= 1), JSON.stringify(box)); }
  assert.deepEqual(boxes.map((box) => box.natural), [false, false, false, false, true]);
  const narrowed = asked.find((body) => body.scope?.project_id === 'oak');
  assert.deepEqual(narrowed.definition.filter.rules.map((r) => r.field), ['satellite', 'person_id', 'at', 'at']);
  await page.locator('.fmd-tile[data-kind=photos] .fmv-open, .fmv-open').nth(0).click();
  assert.deepEqual(await page.evaluate(() => window.__routes.at(-1)?.tab), 'photos_feed');
  await page.locator('.vkp-photo').first().click();
  assert.equal(await page.evaluate(() => window.__photo.route), false);
  await shot('widgets'); assert.deepEqual(errors, []); await close();
});
