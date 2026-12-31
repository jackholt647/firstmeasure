import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The schedule's widgets (docs/architecture/schedule-views.md, "Widgets") on a page with no Scheduling app: a stand-in for
// the published schedule answers the reads and keeps what is saved.
// node --test tests/schedule-widgets-browser.test.mjs   (CHROME_PATH, SCHEDULE_SCREENSHOTS=<dir> for pictures)

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), SHOTS = process.env.SCHEDULE_SCREENSHOTS || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font-family:Arial,sans-serif}</style><script>
window.__APP = { userOrgId:'org_1' }; window.canEdit = true; window.reads = []; window.saves = []; window.opened = [];
window.Portal = { tabs:{ activeId:'x', list:() => [{ id:'scheduling' }], activateTab:(id) => window.opened.push(id) }, navigation:{ navigate:(route) => window.opened.push(route) } };
const iso = (day, h = 0, m = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + day); d.setHours(h, m); return d.toISOString(); };
const who = { ana:{ key:'organization_user:ana', kind:'person', id:'ana', name:'Ana Ruiz' }, red:{ key:'resource_group:red', kind:'group', id:'red', name:'Red crew' } };
const row = (id, kind, title, start, end, on, more) => ({ id, kind, span:false, type_id:kind, type:kind, title, project_id:'p_' + id, project_title:title, address:'1 Oak St', place:null, department_ids:[], branch_id:'default', start, end, all_day:false,
  minutes:(Date.parse(end) - Date.parse(start)) / 60000, parent_id:'', depends_on:[], assignees:on, equipment:[], color:'', icon:'', status:'scheduled', locked:false, done:false, floating:false, repeats:false, confirmation:'', revision:1, can_edit:true, ...more });
window.items = [row('brandt', 'visit', 'Ingrid Brandt', iso(1, 10), iso(1, 11), [who.ana]), row('beck', 'visit', 'Tom Beck', iso(2, 9), iso(2, 10), [who.ana]), row('roof', 'job', 'Okafor roof', iso(0), iso(3), [who.red], { all_day:true })];
window.waitingRows = [{ id:'bundle:hsu', event_id:'hsu', project_id:'p_hsu', kind:'job', title:'Roof repair', project_title:'Daniel Hsu', address:'4 Elm St', days:1, minutes:1440, start:'', needs:'date', assignees:[], children:[] }];
const lane = (one, works) => ({ ...one, photo:'', color:'', icon:'', type:'', department_ids:[], member_ids:[], works });
window.PlatformAPI = { request:async () => ({ authenticated:true, time_zone:'America/New_York', organization:{ id:'org_1' } }), publication:{
  async read(org, { export:name, args }) {
    window.reads.push({ name, args });
    if (name === 'waiting') return { status:'ready', value:{ rows:structuredClone(window.waitingRows) } };
    const only = args.who || [], items = window.items.filter((item) => !only.length || item.assignees.some((one) => only.includes(one.key) || (only.includes('me') && one.id === 'ana')));
    return { status:'ready', value:{ timezone:'America/New_York', can_edit:window.canEdit, items:structuredClone(items), lanes:[lane(who.ana, { sales:true, production:false }), lane(who.red, { sales:false, production:true })], departments:[] } };
  },
  async invoke(org, action, target, input) { window.saves.push({ action, input }); window.waitingRows = []; return { status:'succeeded', value:{ label:'Scheduled', warnings:[], undo:null } }; }
} };
window.put = (id, config, width) => { const box = document.createElement('div'); box.style.cssText = 'width:' + width + 'px;margin:8px'; box.innerHTML = window.FirstMateWidgets.presentationHtml([{ type:'platform_widget', title:'x', widget:{ id, version:'1', target:{ scope:'organization', organizationId:'org_1' }, config } }]); document.body.append(box); };
</script>
<script src="/libraries/platform-ui/platform-ui.js"></script><script src="/libraries/platform-scheduling/company-time.js"></script><script src="/libraries/platform-widgets/runtime.js"></script>
</head><body></body></html>`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

async function open(width, height, more = {}) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'America/New_York', reducedMotion: 'reduce', ...more }), page = await context.newPage(), errors = [], files = [];
  page.setDefaultTimeout(12000);
  // A Tuesday morning: what is planned for the next two days is in the same week.
  await page.clock.setFixedTime(new Date('2027-01-05T14:00:00Z'));
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/h.html') return route.fulfill({ contentType: 'text/html', body: HARNESS });
    files.push(pathname);
    try { return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, pathname)) }); } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://schedule.test/h.html');
  return { page, errors, files, put: (...args) => page.evaluate((given) => window.put(...given), args), shot: async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); }, close: () => context.close() };
}
const text = (page) => page.evaluate(() => document.body.innerText);

test('one widget draws the calendar, Team and the Timeline, without the Scheduling app', async () => {
  const { page, errors, files, put, shot, close } = await open(1280, 900);
  await put('schedule.view', { layout: 'team', range: 'week' }, 1200);
  await page.waitForSelector('.fsw-host [data-item]');
  const words = await text(page);
  assert.match(words, /Ana Ruiz/); assert.match(words, /Red crew/); assert.match(words, /10:00\s+Oak St/);
  await shot('team');
  await page.click('[data-fsw-layout="timeline"]');
  await page.waitForFunction(() => /Okafor roof/.test(document.querySelector('.fsw-body').innerText) && document.querySelector('[data-fsw-range="6week"]'));
  await shot('timeline');
  await page.click('[data-fsw-layout="calendar"]');
  await page.waitForSelector('[data-fsw-range="month"]');
  await page.waitForFunction(() => /Brandt/.test(document.querySelector('.fsw-body').innerText) || document.querySelector('.fsw-body [data-item], .fsw-body [data-event-id]'));
  await shot('calendar');
  assert.ok(!files.some((file) => file.includes('/apps/scheduling/')), 'nothing of the Scheduling app is loaded');
  assert.deepEqual(errors, []);
  await close();
});

test('the Timeline reads the days it shows by itself, and a calendar fades nothing while nothing is being placed', async () => {
  const { page, errors, put, close } = await open(1280, 900);
  await put('schedule.view', { layout: 'timeline', range: '6week' }, 1200);
  await page.waitForFunction(() => /Okafor roof/.test(document.querySelector('.fsw-body')?.innerText || '') && !document.querySelector('.fsw-cover'));
  const asked = await page.evaluate(() => window.reads.filter((entry) => entry.name === 'items').map((entry) => entry.args));
  assert.ok(asked.length && asked.filter((args) => args.from).every((args) => args.from < '2027-01-03' && args.until > '2027-02-13'), JSON.stringify(asked));
  await page.click('[data-fsw-layout="calendar"]');
  await page.waitForSelector('.fsw-body .prs-wrap');
  assert.equal(await page.locator('.fsw-body .prs-wrap.placement-active').count(), 0);
  assert.deepEqual(errors, []);
  await close();
});

test('days that are still on their way say so, and give way when they are here', async () => {
  const { page, errors, put, close } = await open(1280, 900);
  await put('schedule.view', { layout: 'team', range: 'week' }, 1200);
  await page.waitForSelector('.fsw-host [data-item]');
  await page.evaluate(() => { const { publication } = window.PlatformAPI, read = publication.read; const gate = new Promise((done) => { window.arrive = done; }); publication.read = async (...args) => { if (args[1].export === 'items') await gate; return read(...args); }; });
  await page.click('[data-fsw-step="1"]');
  await page.waitForSelector('.fsw-cover');
  await page.evaluate(() => window.arrive());
  await page.waitForFunction(() => !document.querySelector('.fsw-cover'));
  assert.deepEqual(errors, []);
  await close();
});

test('its header folds into one menu on its own width, not the window\'s', async () => {
  const { page, errors, put, shot, close } = await open(1280, 900);
  await put('schedule.view', { layout: 'team' }, 340);
  await page.waitForSelector('.fsw-head button');
  await page.waitForFunction(() => !document.querySelector('.fsw-cover'));
  assert.equal(await page.locator('.fsw-head [data-fsw-layout]:visible').count(), 0);
  const [inside, box] = await page.evaluate(() => { const node = document.querySelector('.fsw'); return [node.scrollWidth, node.clientWidth]; });
  assert.ok(inside <= box, `nothing sticks out at 340 px (${inside} in ${box})`);
  await page.click('.fsw-head [aria-label="View options"]');
  await page.click('[data-fsw-layout="timeline"]:visible');
  await page.waitForFunction(() => /Okafor roof/.test(document.querySelector('.fsw-body').innerText));
  await shot('narrow');
  assert.deepEqual(errors, []);
  await close();
});

test('at 320 px every widget and every layout keeps inside its own width', async () => {
  for (const [kind, config] of [['schedule.view', { layout: 'calendar' }], ['schedule.view', { layout: 'team' }], ['schedule.view', { layout: 'timeline' }], ['schedule.today', {}], ['schedule.waiting', {}]]) {
    const { page, errors, put, shot, close } = await open(336, 800, { hasTouch: true, isMobile: true }), name = `${kind} ${config.layout || ''}`.trim();
    await put(kind, config, 320);
    await page.waitForFunction((view) => (view ? document.querySelector('.fsw-body')?.innerText.trim() : document.querySelector('.fsw-row, [data-wait]')) && !document.querySelector('.fsw-cover'), kind === 'schedule.view');
    await shot(`320-${name.replace(/\W+/g, '-')}`);
    // The widget itself may not be wider than its place, nor a control be cut off or lie outside it.
    const out = await page.evaluate(() => {
      const box = document.querySelector('.fsw'), edge = box.getBoundingClientRect();
      const cut = [...box.querySelectorAll('.fsw-head button, .fsw-row, [data-wait]')].filter((node) => { const at = node.getBoundingClientRect(); return at.width && (at.right > edge.right + 1 || at.left < edge.left - 1); });
      return { width: edge.width, inside: box.scrollWidth, box: box.clientWidth, page: document.documentElement.scrollWidth, cut: cut.map((node) => node.outerHTML.slice(0, 120)) };
    });
    assert.ok(out.width <= 320 && out.inside <= out.box && out.page <= 336, `${name}: ${JSON.stringify(out)}`);
    assert.deepEqual(out.cut, [], name);
    assert.deepEqual(errors, [], name);
    await close();
  }
});

test('what waits is dragged onto a schedule beside it, and saved as one change', async () => {
  const { page, errors, put, shot, close } = await open(1280, 1000);
  await put('schedule.waiting', {}, 420);
  await put('schedule.view', { layout: 'team', range: 'week' }, 1200);
  await page.waitForSelector('[data-wait]');
  await page.waitForSelector('.fsw-host [data-lane]');
  await page.waitForFunction(() => !document.querySelector('.fsw-cover'));
  const from = await page.locator('[data-wait]').boundingBox(), lane = await page.locator('.fsw-host [data-lane="resource_group:red"]').first().boundingBox();
  await page.mouse.move(from.x + 60, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 60, { steps: 4 });
  await page.mouse.move(lane.x + lane.width * 0.6, lane.y + lane.height / 2, { steps: 8 });
  await shot('dragging');
  await page.mouse.up();
  await page.waitForFunction(() => window.saves.length === 1);
  const [{ action, input }] = await page.evaluate(() => window.saves);
  assert.equal(action, 'schedule.changes.apply');
  assert.equal(input.changes.length, 1);
  assert.equal(input.changes[0].id, 'bundle:hsu');
  assert.match(input.changes[0].start, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(input.changes[0].add, ['resource_group:red']);
  await page.waitForFunction(() => !document.querySelector('[data-wait]'), null, { timeout: 5000 });
  assert.match(await text(page), /Nothing to schedule/);
  assert.deepEqual(errors, []);
  await close();
});

test('dragged onto the calendar it shows where it lands, and work is placed on that day', async () => {
  const { page, errors, put, close } = await open(1280, 1000);
  await put('schedule.waiting', {}, 420);
  await put('schedule.view', { layout: 'calendar', range: 'week' }, 1200);
  await page.waitForSelector('[data-wait]');
  await page.waitForSelector('.fsw-host .prs-slot');
  await page.waitForFunction(() => !document.querySelector('.fsw-cover'));
  const from = await page.locator('[data-wait]').boundingBox(), box = await page.locator('.fsw-host').boundingBox();
  const to = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.5 };
  await page.mouse.move(from.x + 60, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 60, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  const day = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).find((node) => node.matches('.prs-slot'))?.dataset.prsDate, to);
  await page.waitForFunction(() => /Hsu/.test(document.querySelector('.fsw-host').innerText));
  await page.mouse.up();
  await page.waitForFunction(() => window.saves.length === 1);
  const [{ input }] = await page.evaluate(() => window.saves);
  assert.equal(input.changes[0].id, 'bundle:hsu');
  assert.equal(input.changes[0].start, day);
  assert.deepEqual(errors, []);
  await close();
});

test('on a phone, what waits is tapped and then the day it goes on, in Team', async () => {
  const { page, errors, put, close } = await open(390, 1200, { hasTouch: true, isMobile: true });
  await put('schedule.waiting', {}, 370);
  await put('schedule.view', { layout: 'team', range: 'week' }, 370);
  await page.waitForSelector('[data-wait]');
  await page.waitForSelector('[data-drop-day]');
  await page.waitForFunction(() => !document.querySelector('.fsw-cover'));
  await page.locator('[data-wait]').tap();
  const day = page.locator('[data-drop-day]').nth(6), key = await day.getAttribute('data-drop-day');
  await day.scrollIntoViewIfNeeded();
  await day.tap({ position: { x: 200, y: 20 } });
  await page.waitForFunction(() => window.saves.length === 1);
  const [{ input }] = await page.evaluate(() => window.saves);
  assert.equal(input.changes[0].id, 'bundle:hsu');
  assert.equal(input.changes[0].start, key);
  assert.deepEqual(errors, []);
  await close();
});

test('someone who may not change the schedule sees it, and what waits opens instead of being placed', async () => {
  const { page, errors, put, close } = await open(1280, 1000);
  await page.evaluate(() => { window.canEdit = false; });
  await put('schedule.waiting', {}, 420);
  await put('schedule.view', { layout: 'team', range: 'week' }, 1200);
  await page.waitForSelector('[data-wait]');
  await page.waitForSelector('.fsw-host [data-item]');
  await page.click('[data-wait]');
  await page.waitForFunction(() => window.opened.length > 0);
  assert.deepEqual(await page.evaluate(() => window.opened), ['scheduling']);
  assert.equal(await page.evaluate(() => window.saves.length), 0);
  assert.deepEqual(errors, []);
  await close();
});

test('next visits are one person\'s, in order, and a read that brings nothing new changes nothing', async () => {
  const { page, errors, put, shot, close } = await open(390, 800, { hasTouch: true, isMobile: true });
  await put('schedule.today', {}, 366);
  await page.waitForSelector('.fsw-row');
  assert.deepEqual(await page.locator('.fsw-row strong').allInnerTexts(), ['Ingrid Brandt', 'Tom Beck']);
  assert.deepEqual((await page.evaluate(() => window.reads.find((read) => read.name === 'items'))).args.who, ['me']);
  assert.equal(await page.locator('.fsw-day').first().innerText(), 'Tomorrow');
  await shot('next-visits');
  const changed = await page.evaluate(async () => {
    let count = 0; const watch = new MutationObserver((list) => { count += list.length; }); watch.observe(document.querySelector('.fsw-rows'), { childList: true, subtree: true, attributes: true, characterData: true });
    const before = window.reads.length;
    window.dispatchEvent(new CustomEvent('fm:projects:refresh'));
    await new Promise((resolve) => setTimeout(resolve, 900));
    return { count, read: window.reads.length > before };
  });
  assert.deepEqual(changed, { count: 0, read: true });
  assert.deepEqual(errors, []);
  await close();
});
