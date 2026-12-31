import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// What the Views app does with any kind of view (docs/architecture/crm.md, "Kinds"; GP-774): the one-tap filters, tile
// size, tiles drawn from a kind's own card, and a layout a kind draws by itself. Every answer is made up here.
// node --test tests/crm-view-kinds-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), ORIGIN = 'http://crm.test', SHOTS = process.env.CRM_SCREENSHOTS || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const all = (...rules) => ({ match: 'all', rules });
const KINDS = [
  { id: 'people', label: 'People', term: '', one: { label: 'person' }, icon: 'fa-id-badge', layouts: ['tiles', 'list'], usual_layouts: ['tiles', 'list'], own_layouts: [], app: 'portal.crm', group_by: 'department', quick: ['department'],
    card: { title: ['name'], sub: ['title'], images: ['initials'], pills: ['department'] }, start: null, row_keys: null, rowless: false, paged: false, movable: '', opens: 'own', subject: '', client: 'test-people.js' },
  { id: 'wall', label: 'Wall', term: '', one: { label: 'picture' }, icon: 'fa-images', layouts: ['mosaic', 'list'], usual_layouts: ['mosaic'], own_layouts: [{ id: 'mosaic', label: 'Mosaic', icon: 'fa-images', sizes: true }], app: 'portal.crm', group_by: '', quick: [],
    card: null, start: null, row_keys: null, rowless: false, paged: true, movable: '', opens: '', subject: '', client: 'test-wall.js' }
];
const PEOPLE = [['Ada Park', 'Foreman', 'production'], ['Ben Cole', 'Rep', 'sales'], ['Cy Ray', 'Rep', 'sales'], ['Di Voss', 'Manager', 'office']].map(([name, title, department], i) => ({ id: `u${i}`, name, title, department, crew: i ? 'a' : 'b' }));
const FIELDS = [{ key: 'crew', label: 'Crew', type: 'select', options: [{ value: 'b', label: 'Blue', color: '#2563eb' }, { value: 'a', label: 'Amber', color: '#f59e0b' }, { value: 'z', label: 'Zinc', color: '#667085' }] }, { key: 'name', label: 'Name', type: 'text', column: true, sortable: true }, { key: 'title', label: 'Title', type: 'text', column: true }, { key: 'department', label: 'Department', type: 'select', column: true, groupable: true, options: [{ value: 'sales', label: 'Sales' }, { value: 'production', label: 'Production' }, { value: 'office', label: 'Office' }] }];
const view = (id, name, collection, definition) => ({ id, name, collection, definition: { filter: all(), sort: [], group_by: '', layout: 'list', layouts: [], columns: [], ...definition }, visibility: 'private', owner_user_id: 'me', role_ids: [], default_role_ids: [], preset_key: '', revision: 1, editable: true, pinned: true, hidden: false, is_default: false });
const VIEWS = [
  view('v_people', 'People', 'people', { layout: 'tiles', layouts: ['tiles', 'list'], quick: ['department', 'crew'], segments: [{ id: 'reps', name: 'Reps', filter: all({ field: 'title', operator: 'equals', value: 'Rep' }) }, { id: 'away', name: 'Away', optional: true, filter: all({ field: 'title', operator: 'equals', value: 'Nobody' }) }] }),
  view('v_wall', 'Wall', 'wall', { layout: 'mosaic', layouts: ['mosaic', 'list'], segment: 'new', segments: [{ id: 'new', name: 'New', filter: all({ field: 'fresh', operator: 'equals', value: 'true' }) }] })
];
const matches = (row, filter) => (filter?.rules || []).every((r) => r.rules ? matches(row, r) : [r.value].flat().includes(row[r.field]));
const FILES = {
  'test-people.js': `FirstMateViewKinds.register('people', { mount(){}, open(row){ window.__opened = row.name; } });`,
  'test-wall.js': `FirstMateViewKinds.register('wall', { mount(root, host){ const log = window.__wall = { mounts: (window.__wall?.mounts || 0) + 1, updates: [], refreshed: 0, gone: 0 }; const see = () => log.updates.push(host.definition()); root.innerHTML = '<p class="wall">wall</p>'; host.tools.insertAdjacentHTML('beforeend', '<button class="wall-tool">Take photo</button>'); see(); log.read = () => host.read({ range: { from: '2026-12-01', to: '2026-12-31' } }); return { update: see, refresh(){ log.refreshed++; }, destroy(){ log.gone++; } }; } });`
};
const SCRIPTS = ['platform-language/platform-language', 'platform-terminology/platform-terminology', 'platform-api/platform-api', 'platform-ui/platform-ui', 'conditions/conditions', 'app-runtime/slot-resolve', 'list-actions/list-actions', 'apps/crm/actions', 'apps/crm/layouts', 'view-kinds/view-kinds', 'apps/crm/kinds', 'apps/crm/app'];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(viewport, viewId) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' }), asked = [], errors = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url()), send = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/crm.html') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/libraries/settings-kit/kit.css"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:sans-serif}#main{height:100%}</style>
<script>window.__APP={orgId:'org_t'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};window.Portal={navigation:{read:()=>({tab:'crm',crmView:'${viewId}'}),push(){},replace(){},registerHandler(){return ()=>{}}}};</script>${SCRIPTS.map((s) => `<script src="/libraries/${s}.js"></script>`).join('')}</head><body><div id="main"></div><script>window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'org_t'});</script></body></html>` });
    if (url.pathname.endsWith('/meta')) return send({ ok: true, user_id: 'me', collections: KINDS, can_share_views: true, sources: [], outcomes: [], capabilities: {} });
    if (url.pathname.endsWith('/views')) return send({ ok: true, views: VIEWS });
    if (url.pathname.endsWith('/query')) {
      const body = JSON.parse(request.postData()); asked.push(body);
      if (body.collection === 'wall') return send({ ok: true, total: null, rows: [], groups: [], fields: [{ key: 'fresh', label: 'New', type: 'bool' }], labels: {}, fields_key: 'w', segments: { '': 9, new: 4 } });
      const def = body.definition, segment = def.segments?.find((s) => s.id === def.segment), rows = PEOPLE.filter((r) => matches(r, def.filter) && matches(r, segment?.filter));
      return send({ ok: true, total: rows.length, rows, groups: [], fields: FIELDS, labels: {}, fields_key: 'p', segments: { '': 4, reps: 2, away: 0 }, ...(body.count_by ? { counts: { crew: { a: 3, b: 1 } } } : {}) });
    }
    if (url.pathname.startsWith('/v1/')) return send({ ok: true });
    const own = FILES[path.basename(url.pathname)]; if (own) return route.fulfill({ contentType: 'text/javascript', body: own });
    try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.goto(`${ORIGIN}/crm.html`);
  return { page, asked, errors, shot: async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } } };
}

test('one-tap filters, tile size and a card of its own, on a desktop and a phone', async () => {
  for (const viewport of [{ width: 1300, height: 800 }, { width: 390, height: 844 }]) {
    const { page, asked, errors, shot } = await open(viewport, 'v_people'), phone = viewport.width < 800;
    await page.waitForSelector('.crm-tile');
    assert.deepEqual(await page.locator('.crm-tile').evaluateAll((els) => els.map((el) => el.dataset.row)), ['u0', 'u1', 'u2', 'u3']);
    assert.match(await page.locator('.crm-tile').first().innerText(), /Ada Park[\s\S]*Foreman/, 'what a tile shows is the kind\'s card');
    assert.equal(await page.locator('.crm-taps').count(), 0, 'filters have no row of their own');
    const filters = async () => { await page.click('[data-filter]'); await page.waitForSelector('.crm-filter-menu'); };
    await filters();
    assert.deepEqual((await page.locator('.crm-filter-menu > button, .crm-filter-group > button, .crm-filter-more').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['All 4', 'Amber 3', 'Blue 1', 'Unused 1', 'Reps 2', 'Department'], 'the coloured field by how many each holds, what holds none folded, an optional part with nothing in it not there');
    assert.deepEqual(asked.at(-1).count_by.map((one) => one.field), ['department', 'crew']);
    await page.click('[data-filter-part="reps"]');
    await page.waitForFunction(() => document.querySelectorAll('.crm-tile').length === 2);
    assert.equal(await page.locator('.crm-savebar:visible, [data-save-view]:visible').count(), 0, 'tapping is looking, not editing');
    assert.equal((await page.locator('[data-filter]').innerText()).trim(), 'Reps', 'the button says what is chosen');
    await filters(); await page.click('[data-filter-all]');
    await filters(); await page.click('[data-filter-fold="department"]');
    await page.click('[data-tap-value="production"]');
    await page.waitForFunction(() => document.querySelectorAll('.crm-tile').length === 1);
    assert.equal(asked.at(-1).definition.quick, undefined);
    await page.keyboard.press('Escape');
    await filters(); await page.click('.crm-filter-group > [data-filter-lead="b"]');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-filter] .crm-tap-dot')).backgroundColor === 'rgb(37, 99, 235)'); // in its colour
    assert.equal((await page.locator('[data-filter]').innerText()).replace(/\s+/g, ' ').trim(), 'Blue +1');
    await filters(); await page.click('.crm-filter-group > [data-filter-lead="b"]');
    assert.equal(await page.locator('.crm-filter-menu').count(), 0); assert.match(await page.locator('[data-filter]').innerText(), /Production/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
    await shot(`kinds-people-${viewport.width}`);
    if (!phone) {
      const width = () => page.locator('.crm-tile').first().evaluate((el) => el.getBoundingClientRect().width), before = await width(), sent = asked.length;
      await page.locator('[data-kind-tools] input[type="range"]').fill('5');
      assert.ok(await width() > before, 'bigger tiles');
      assert.equal(asked.length, sent, 'and nothing is asked for again');
    }
    await page.locator('.crm-tile').first().click();
    await page.waitForFunction(() => window.__opened === 'Ada Park');
    assert.deepEqual(errors, []);
    await page.context().close();
  }
});

test('a kind that draws itself: mounted once, given the view as it is read, and asked again when that changes', async () => {
  const { page, asked, errors, shot } = await open({ width: 1300, height: 800 }, 'v_wall');
  await page.waitForSelector('.wall');
  await page.waitForSelector('[data-filter]');
  assert.deepEqual([asked[0].limit, asked[0].row_fields], [1, ['id']], 'the app asks only for the fields and counts');
  const last = () => page.evaluate(() => ({ ...window.__wall, last: window.__wall.updates.at(-1) }));
  assert.deepEqual((await last()).last.filter.rules, [{ field: 'fresh', operator: 'equals', value: 'true' }], 'the tapped filter is in what it reads');
  await page.click('[data-filter]'); await page.click('[data-filter-all]');
  await page.waitForFunction(() => !window.__wall.updates.at(-1).filter.rules.length);
  await page.locator('[data-kind-tools] input[type="range"]').fill('5');
  assert.equal((await last()).last.tiles.size, 5);
  assert.equal(await page.locator('.wall-tool').count(), 1, 'its own button stays in the header');
  assert.equal((await last()).mounts, 1, 'drawn once');
  await page.evaluate(() => window.__wall.read());
  assert.deepEqual(asked.at(-1).range, { from: '2026-12-01', to: '2026-12-31' });
  await shot('kinds-wall');
  await page.click('[data-layout="list"]');
  await page.waitForFunction(() => window.__wall.gone === 1);
  assert.equal(await page.locator('.wall').count(), 0);
  assert.deepEqual(errors, []);
});

test('Edit view › Shows: what the new kind has no field for goes, its usual look is taken, and the panel names its columns', async () => {
  const { page, asked, errors } = await open({ width: 1300, height: 800 }, 'v_people');
  await page.waitForSelector('.crm-tile');
  await page.click('[data-filter]'); await page.click('[data-filter-part="reps"]');
  await page.click('.crm-edit-btn'); await page.waitForSelector('.crm-ev.in');
  await page.click('.crm-ev [data-ev="kind"]'); await page.locator('.fmst-menu [role=option]', { hasText: 'Wall' }).click();
  await page.waitForSelector('.wall');
  const sent = asked.at(-1); assert.equal(sent.collection, 'wall');
  assert.deepEqual([sent.definition.segments, sent.definition.filter.rules, sent.definition.quick], [undefined, [], undefined], 'a quick filter about people does not hide pictures');
  assert.equal(await page.locator('.crm-ev [data-ev^="segment"]').count(), 0);
  await page.click('.crm-ev [data-ev="kind"]'); await page.locator('.fmst-menu [role=option]', { hasText: 'People' }).click();
  await page.waitForSelector('.crm-tile');
  await page.click('[data-layout="list"]');
  await page.click('[data-ev-section="columns"] [data-ev="open"]');
  await page.waitForFunction(() => [...document.querySelectorAll('.crm-ev [data-ev="field-drop"]')].map((b) => b.dataset.id).join() === 'name,title,department');
  assert.deepEqual(errors, []);
});
