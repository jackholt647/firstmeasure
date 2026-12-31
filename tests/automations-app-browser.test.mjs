// The Automations app (docs/architecture/automations-app.md, "The app") in Chromium, against the inventory fixture
// (public/libraries/apps/automations/fixture.json): the assistant workspace with the conversation on the left, the
// list grouped where each automation lives, no native unstyled controls, the filters, the detail and writing a title
// and description, on/off, selecting into the conversation, and the phone layout. The real select list and
// workspace libraries run; the assistant's server is a stub. Set AUTOMATIONS_SCREENSHOTS to a folder to keep a
// screenshot at each size.
// node --test tests/automations-app-browser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const ORIGIN = 'http://fm.test';
const SHOTS = process.env.AUTOMATIONS_SCREENSHOTS || '';
const FIXTURE = JSON.parse(await readFile(path.join(PUBLIC, 'libraries/apps/automations/fixture.json'), 'utf8'));
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/portal/theme.css">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#f0f2f5}#host{height:100vh;display:flex;flex-direction:column}</style>
<script>
  window.Portal = {};
  window.__APP = { orgId: 'org_test' };
  // The assistant's server: a thread and nothing in it. Every turn's ui_context is kept for the test.
  window.__sent = [];
  const thread = { id: 'thread_automations', title: 'Automations', messages: [] };
  window.AssistantAPI = new Proxy({
    context: async () => ({ main_thread: thread, threads: [thread], agents: [], dashboard: [], settings: { assistant_name: 'Assistant' } }),
    thread: async () => ({ thread }),
    messages: async () => ({ messages: [] }),
    send: async (orgId, threadId, body) => { window.__sent.push(body); return { message: { id: 'm' + window.__sent.length, role: 'assistant', content: 'Here is what it does.' }, messages: [] }; }
  }, { get: (target, key) => target[key] || (async () => ({})) });
</script>
<script src="/libraries/select-list/select-list.js"></script>
<script src="/libraries/platform-assistant/platform-assistant.js"></script>
<script>{ const dock = window.PlatformAssistant.dock, host = dock.host; dock.host = (el, controls) => { window.__dock = controls; return host.call(dock, el, controls); }; }</script>
<script src="/libraries/apps/automations/app.js"></script>
</head><body><div id="host"></div></body></html>`;

/** The top bar's assistant button, which is this conversation while the app is open. */
const toggleChat = async (page) => { await page.evaluate(() => window.__dock.toggle()); await page.waitForTimeout(450); };

/** The inventory routes over a copy of the fixture: PATCH writes title, description and enabled, checking the revision. */
function server(){
  const entries = structuredClone(FIXTURE.entries);
  const patches = [];
  const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  return {
    patches,
    detailDelay: 0, // ms before one entry's detail answers, as on dev, where it lands after the row has started opening
    handle(request){
      const url = new URL(request.url());
      const match = url.pathname.match(/^\/v1\/automations\/organizations\/org_test\/(inventory(?:\/([^/]+))?|conversation)$/);
      if (!match) return json(404, { error: 'not_found' });
      if (match[1] === 'conversation') return json(200, { thread: { id: 'thread_automations', title: 'Automations' } });
      if (!match[2]) return json(200, { entries, counts: FIXTURE.counts, generated_at: FIXTURE.generated_at });
      const entry = entries.find((one) => one.ref === decodeURIComponent(match[2]));
      if (!entry) return json(404, { error: 'not_found' });
      if (request.method() === 'GET') return json(200, { entry: { ...entry, raw: { source_key: entry.source_key, title: entry.title, description: entry.description, actions: entry.actions } } });
      const body = JSON.parse(request.postData() || '{}');
      patches.push({ ref: entry.ref, ...body });
      if (Number(body.revision) !== Number(entry.revision)) return json(409, { error: 'conflict' });
      if ('enabled' in body && (['scope_trigger', 'flow_effect'].includes(entry.source) || entry.source_key.endsWith(':default'))) return json(400, { error: 'automation_switch_unsupported' });
      for (const key of ['title', 'description', 'enabled']) if (key in body) entry[key] = body[key];
      entry.missing = [!entry.title && 'title', !entry.description && 'description'].filter(Boolean);
      entry.revision += 1;
      return json(200, { entry });
    }
  };
}

/** The app at a size. `chat` has it as somebody who keeps the conversation open sees it. */
async function withApp(viewport, run, { chat = false, ...mountOptions } = {}){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const api = server();
  try {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      if (url.pathname.startsWith('/v1/')) {
        if (api.detailDelay && route.request().method() === 'GET' && /\/inventory\/[^/]+$/.test(url.pathname)) await new Promise((done) => setTimeout(done, api.detailDelay));
        return route.fulfill(api.handle(route.request()));
      }
      try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto(`${ORIGIN}/`);
    if (chat) await page.evaluate(() => localStorage.setItem('fmau:chat', 'open'));
    await page.evaluate((options) => { window.__app = window.FirstMateAutomations.mount(document.getElementById('host'), { orgId: 'org_test', ...options }); return window.__app.ready; }, mountOptions);
    await page.waitForSelector('.fmau-row');
    await run(page, api);
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
}
async function shot(page, name){
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
const rows = (page) => page.$$eval('.fmau-row', (list) => list.map((row) => row.dataset.ref));
/** Native controls a person could see unstyled: any shown select, checkbox not drawn by our switch or check, or a button without our classes. */
const nativeControls = (page) => page.evaluate(() => {
  const scope = [...document.querySelectorAll('.fmau, .fmau-chips, .fmau-menu')];
  const found = [];
  for (const root of scope) for (const el of root.querySelectorAll('select, input[type="checkbox"], input[type="radio"], button')) {
    const style = getComputedStyle(el);
    if (el.tagName === 'SELECT') { if (el.checkVisibility()) found.push(`select ${el.outerHTML.slice(0, 80)}`); continue; }
    if (el.tagName === 'INPUT') { if (style.opacity !== '0' || !el.closest('.fmau-switch, .fmau-check')) found.push(`input ${el.outerHTML.slice(0, 80)}`); continue; }
    if (!el.matches('.fmau-btn, .fmau-chip, .fmau-fold, .fm-select-list-trigger, .fmau-menu button')) found.push(`button ${el.outerHTML.slice(0, 100)}`);
  }
  return found;
});
const box = (page, selector) => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; });

const ACTIVE = FIXTURE.entries.filter((entry) => entry.active !== false);
const opacity = (page, selector) => page.$eval(selector, (el) => Number(getComputedStyle(el).opacity));

// Opens the lowest row whose head shows in the list, then measures where the opened item sits in the list's own scroller.
async function openLowRowAndMeasure(page, scope = '', { during } = {}){
  const ref = await page.evaluate((scope) => {
    const list = document.querySelector(`${scope} .fmau-list`), l = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll('.fmau-row')].filter((row) => { const b = row.getBoundingClientRect(); return b.height && b.top >= l.top && b.bottom <= l.bottom; });
    return rows.at(-1)?.dataset.ref;
  }, scope);
  await page.locator(`${scope} .fmau-row[data-ref="${ref}"]`).click();
  if (during) await during();
  await page.waitForSelector(`${scope} [data-fmau-expanded="${ref}"] [data-fmau-words]`);
  await page.waitForTimeout(2400);
  return page.evaluate(({ scope, ref }) => {
    const list = document.querySelector(`${scope} .fmau-list`), l = list.getBoundingClientRect();
    const item = list.querySelector(`.fmau-item[data-item="${ref}"]`).getBoundingClientRect();
    const head = list.querySelector(`.fmau-row[data-ref="${ref}"]`).getBoundingClientRect();
    return { ref, scrollTop: list.scrollTop, listTop: l.top, listBottom: l.top + list.clientHeight, top: item.top, bottom: item.bottom, headTop: head.top, headBottom: head.bottom, windowScroll: scrollY };
  }, { scope, ref });
}
function assertRevealed(m, label){
  const room = m.listBottom - m.listTop, height = m.bottom - m.top;
  if (height <= room) {
    assert.ok(m.top >= m.listTop - 1 && m.bottom <= m.listBottom + 1, `${label}: ${m.ref} opened wholly in view (${Math.round(m.top)}..${Math.round(m.bottom)} in ${Math.round(m.listTop)}..${Math.round(m.listBottom)}, scrollTop ${m.scrollTop})`);
    const above = m.top - m.listTop, below = m.listBottom - m.bottom;
    assert.ok(Math.abs(above - below) < 40 || m.scrollTop === 0 || below < 12, `${label}: roughly centred (${Math.round(above)} above, ${Math.round(below)} below)`);
  } else {
    assert.ok(m.headTop >= m.listTop - 1 && m.headTop <= m.listTop + 24, `${label}: taller than the list, its head stays at the top (${Math.round(m.headTop)} vs ${Math.round(m.listTop)})`);
  }
  assert.equal(m.windowScroll, 0, `${label}: the list scrolls, not the window`);
}

test('desktop: the conversation on the page, one header row, thin rows of title and description, groups in order', async () => {
  await withApp({ width: 1600, height: 1000 }, async (page) => {
    // Closed until it is asked for, as everywhere: no conversation, no ticks to bring a row into it, and rows that still line up.
    assert.equal(await page.locator('.fma-ws>.fma-ws-chat').isVisible(), false);
    assert.equal(await page.locator('.fmau-check:visible').count(), 0);
    const lines = () => page.$$eval('.fmau-row', (rows) => [...new Set(rows.filter((row) => row.checkVisibility() && row.querySelector('.fmau-switch')).map((row) => Math.round(row.querySelector('.fmau-switch').getBoundingClientRect().right)))].length);
    assert.equal(await lines(), 1, 'every switch is under the one above');
    await toggleChat(page);
    const chat = await box(page, '.fma-ws>.fma-ws-chat'), content = await box(page, '.fma-ws>.fma-ws-content');
    assert.ok(chat.width > 240 && chat.x < content.x, `the conversation opens on the left (${chat.x}+${chat.width} vs ${content.x})`);
    assert.equal(await lines(), 1);
    assert.equal(await page.$eval('.fma-ws>.fma-ws-chat', (el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'no column background of its own');
    assert.equal(await page.$eval('.fmau', (el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'the app has no panel background');
    assert.equal(await page.locator('.fma-ws .fma-welcome .hint').evaluateAll((els) => els.filter((el) => el.checkVisibility()).length), 0, 'no big welcome');
    await shot(page, 'desktop-1600');
    const bar = await box(page, '.fmau-bar');
    assert.ok(bar.height < 48, `one header row (${bar.height}px)`);
    assert.deepEqual(await page.$$eval('.fmau-group', (groups) => groups.map((g) => g.dataset.group)),
      ['new_leads', 'pipeline:tpl_sales', 'pipeline:tpl_install', 'contacts', 'organization', 'flows', 'connections'], 'groups in order; an inactive pipeline is left out');
    assert.deepEqual(await page.$$eval('[data-group="pipeline:tpl_sales"] .fmau-stage', (stages) => stages.map((s) => s.firstElementChild.nextElementSibling.textContent)), ['All stages', 'Appointment', 'Quote sent'], 'a pipeline lists its stages, every-stage ones first');
    assert.equal((await rows(page)).length, ACTIVE.length);

    // A titled row: its title and its description; its code only on hover.
    const described = page.locator('.fmau-row[data-ref="A-R2T7"]');
    assert.equal(await described.locator('.fmau-title').innerText(), 'Missed calls go to Sales');
    assert.match(await described.locator('.fmau-second').innerText(), /^A lead that comes from a missed call/);
    assert.equal(await opacity(page, '.fmau-row[data-ref="A-R2T7"] .fmau-ref'), 0, 'the code is hidden until hover');
    await described.hover();
    await page.waitForTimeout(200);
    assert.equal(await opacity(page, '.fmau-row[data-ref="A-R2T7"] .fmau-ref'), 1, 'and shows on hover');
    const rowBox = await box(page, '.fmau-row[data-ref="A-R2T7"]');
    assert.ok(rowBox.height <= 54, `a row is two thin lines (${rowBox.height}px)`);
    // No title: the code is the name; no description: a small flag and what it does as the second line.
    const untitled = page.locator('.fmau-row[data-ref="A-B8HC"]');
    assert.equal(await untitled.locator('.fmau-ref').innerText(), 'A-B8HC');
    assert.equal(await opacity(page, '.fmau-row[data-ref="A-B8HC"] .fmau-ref'), 1);
    assert.equal(await untitled.locator('.fmau-title.none').innerText(), 'No title');
    assert.equal(await untitled.locator('[data-fmau-no-description]').innerText(), 'No description');
    assert.match(await untitled.locator('.fmau-second').innerText(), /^When a lead enters Appointment: Text the customer/);
    const title = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-title'), toggle = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-switch');
    assert.ok(Math.abs((toggle.y + toggle.height / 2) - (title.y + title.height / 2)) < 8, 'the switch is on the title line');
    assert.equal(await page.locator('.fmau-detail, [data-fmau-detail]').count(), 0, 'there is no detail column');
    assert.deepEqual(await nativeControls(page), [], 'only our controls are drawn');
    assert.equal(await page.locator('.fmau .fm-select-list').count(), 4, 'every choice is a FirstMateSelectList');
  });
});

test('filters: where, missing a description, inactive, topic, on/off and text', async () => {
  await withApp({ width: 1280, height: 800 }, async (page) => {
    await shot(page, 'list-1280');
    const missing = ACTIVE.filter((entry) => !entry.description).map((entry) => entry.ref);
    assert.equal(await page.locator('[data-fmau-missing-count]').innerText(), String(missing.length));
    await page.locator('[data-fmau-missing]').click();
    assert.deepEqual((await rows(page)).sort(), [...missing].sort());
    await page.locator('[data-fmau-missing]').click();

    // At this width the four lists are behind Filters.
    assert.ok(await page.locator('[data-fmau-filters]').isVisible(), 'Filters holds the lists when the app is narrow');
    await page.locator('[data-fmau-filters]').click();
    assert.ok(await page.locator('[data-fmau-filterset]').isVisible());
    // Where: a pipeline's stage.
    await page.locator('[data-fmau-filter="where"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Sales › Appointment' }).first().click();
    assert.deepEqual((await rows(page)).sort(), ACTIVE.filter((entry) => entry.group.id === 'pipeline:tpl_sales' && entry.group.stage_id === 'appointment').map((entry) => entry.ref).sort());
    assert.equal(await page.locator('[data-fmau-filters-count]').innerText(), '1', 'Filters counts what is chosen');
    await page.locator('[data-fmau-filter="where"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Everywhere' }).first().click();

    // Inactive ones are left out until asked for.
    assert.equal(await page.locator('[data-fmau-inactive-count]').innerText(), '1');
    assert.equal(await page.locator('.fmau-row[data-ref="A-X7KR"]').count(), 0);
    await page.locator('[data-fmau-inactive]').click();
    assert.equal(await page.locator('.fmau-row[data-ref="A-X7KR"] .fmau-flag.quiet').innerText(), 'Inactive');
    await page.locator('[data-fmau-inactive]').click();

    // Topic, through the select list itself.
    await page.locator('[data-fmau-filter="topic"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Messages' }).first().click();
    assert.deepEqual((await rows(page)).sort(), ACTIVE.filter((entry) => entry.topic === 'messages').map((entry) => entry.ref).sort());
    await shot(page, 'filters-1280');
    await page.locator('[data-fmau-filter="topic"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Every topic' }).first().click();

    await page.locator('[data-fmau-filter="state"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option:visible', { hasText: /^Off$/ }).first().click();
    assert.deepEqual((await rows(page)).sort(), ACTIVE.filter((entry) => entry.enabled === false).map((entry) => entry.ref).sort());

    await page.locator('[data-fmau-text]').fill('angi');
    await page.waitForFunction(() => document.querySelectorAll('.fmau-row').length === 0);
    assert.match(await page.locator('.fmau-empty').innerText(), /Nothing matches/);
    await page.locator('[data-fmau-clear]').click();
    assert.equal((await rows(page)).length, ACTIVE.length, 'Clear filters brings every row back');
    await page.locator('[data-fmau-text]').fill('A-J4ES');
    await page.waitForFunction(() => document.querySelectorAll('.fmau-row').length === 1);
    assert.deepEqual(await rows(page), ['A-J4ES'], 'a code finds its automation');
    assert.equal(await opacity(page, '.fmau-row[data-ref="A-J4ES"] .fmau-ref'), 1, 'and shows the code while searching');
  }, { chat: true });
});

test('a row opens in place, full width, in columns, scrolled into view; describe it, on and off, into the conversation', async () => {
  await withApp({ width: 1280, height: 800 }, async (page, api) => {
    await page.locator('.fmau-row[data-ref="A-B8HC"]').click();
    const item = page.locator('.fmau-item[data-item="A-B8HC"]');
    await page.waitForSelector('[data-fmau-expanded="A-B8HC"] [data-fmau-words]');
    await page.waitForTimeout(700);
    assert.ok(await item.evaluate((el) => el.classList.contains('open')));
    const expanded = page.locator('[data-fmau-expanded="A-B8HC"]');
    assert.match(await expanded.locator('[data-fmau-words]').innerText(), /When a lead enters Appointment[\s\S]*Text the customer “See you soon”/);
    assert.match(await expanded.locator('.fmau-where').innerText(), /Sales › Appointment[\s\S]*Changed in Project Scopes[\s\S]*A-B8HC/);
    assert.equal(await expanded.locator('[data-fmau-raw]').getAttribute('open'), null, 'the declaration is folded');
    const sections = await expanded.locator('.fmau-cols>.fmau-sec').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().x)));
    assert.equal(new Set(sections).size, 3, `three columns side by side at 1280 (${sections})`);
    const itemBox = await box(page, '.fmau-item[data-item="A-B8HC"]'), listBox = await box(page, '.fmau-list');
    assert.ok(itemBox.width > listBox.width - 30, 'full width');
    assert.ok(itemBox.y >= listBox.y - 1 && itemBox.y + itemBox.height <= listBox.y + listBox.height + 1, `scrolled wholly into view (${itemBox.y}..${itemBox.y + itemBox.height} in ${listBox.y}..${listBox.y + listBox.height})`);
    await expanded.locator('[data-fmau-raw] summary').click();
    assert.match(await expanded.locator('[data-fmau-raw] pre').innerText(), /"source_key": "scope:tpl_sales:node:appointment:binding:onReady:b_1"/);
    assert.deepEqual(await nativeControls(page), []);
    await shot(page, 'expanded-1280');

    await expanded.locator('[data-fmau-title-input]').fill('Appointment text');
    await expanded.locator('[data-fmau-desc-input]').fill('Texts the customer when an appointment is booked, so they know we are coming.');
    await expanded.locator('[data-fmau-save]').click();
    await page.waitForFunction(() => document.querySelector('.fmau-row[data-ref="A-B8HC"] .fmau-title')?.textContent === 'Appointment text');
    assert.deepEqual(api.patches.at(-1), { ref: 'A-B8HC', title: 'Appointment text', description: 'Texts the customer when an appointment is booked, so they know we are coming.', revision: 31 }, 'describe sends the title, the description and the revision read');
    assert.equal(await page.locator('[data-fmau-missing-count]').innerText(), String(ACTIVE.filter((entry) => !entry.description).length - 1));
    assert.match(await page.locator('[data-fmau-expanded="A-B8HC"] [data-fmau-status]').innerText(), /Saved/);
    assert.match(await page.locator('.fmau-row[data-ref="A-B8HC"] .fmau-second').innerText(), /^Texts the customer/, 'the description is now the second line');

    // On and off from the row.
    await page.locator('.fmau-row[data-ref="A-7K3Q"] [data-fmau-toggle]').click();
    await page.waitForFunction(() => document.querySelector('.fmau-row[data-ref="A-7K3Q"]')?.classList.contains('off'));
    assert.deepEqual(api.patches.at(-1), { ref: 'A-7K3Q', enabled: false, revision: 12 });
    assert.ok(await item.evaluate((el) => el.classList.contains('open')), 'a switch elsewhere leaves the open one open');

    // No switch where the server has none: a trigger, a flow outcome and the routing default say On or Off instead.
    for (const ref of ['A-Q5VE', 'A-P2XA', 'A-D9QF']) {
      assert.equal(await page.locator(`.fmau-row[data-ref="${ref}"] [data-fmau-toggle]`).count(), 0, `${ref} has no switch`);
      assert.match(await page.locator(`.fmau-row[data-ref="${ref}"] .fmau-state`).innerText(), /^(On|Off)$/);
    }
    assert.equal(await page.locator('.fmau-row[data-ref="A-6TJX"] [data-fmau-toggle]').count(), 1, 'a timer keeps its switch');

    // Selected into the conversation: a chip, and ui_context.selected_refs.
    await page.locator('.fmau-row[data-ref="A-7K3Q"] [data-fmau-select]').click();
    await page.locator('.fmau-row[data-ref="A-Q5VE"] [data-fmau-select]').click();
    assert.deepEqual(await page.$$eval('.fmau-chips [data-fmau-unselect]', (chips) => chips.map((chip) => chip.dataset.fmauUnselect)), ['A-7K3Q', 'A-Q5VE']);
    const context = await page.evaluate(() => window.__app.context());
    assert.deepEqual([context.surface, context.selected_refs, context.open_ref], ['automations', ['A-7K3Q', 'A-Q5VE'], 'A-B8HC']);
    await page.locator('.fmau-chips [data-fmau-unselect="A-Q5VE"]').click();
    assert.deepEqual((await page.evaluate(() => window.__app.context())).selected_refs, ['A-7K3Q']);

    // Another row opens and this one closes; clicking the open row again closes it.
    await page.locator('.fmau-row[data-ref="A-R2T7"]').click();
    await page.waitForSelector('.fmau-item[data-item="A-R2T7"].open [data-fmau-words]');
    assert.ok(!(await item.evaluate((el) => el.classList.contains('open'))), 'one open at a time');
    await page.locator('.fmau-row[data-ref="A-R2T7"]').click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fmau-item.open').count(), 0);
    assert.equal(await page.locator('[data-fmau-expanded]').count(), 0, 'closed, the expanded view goes');
    assert.equal((await page.evaluate(() => window.__app.context())).open_ref, undefined);
    assert.deepEqual(await nativeControls(page), []);
  }, { chat: true });
});

test('groups and stages fold, and stay folded for the person', async () => {
  await withApp({ width: 1280, height: 800 }, async (page) => {
    const height = (selector) => page.$eval(selector, (el) => el.getBoundingClientRect().height);
    await page.locator('[data-fmau-fold="g:pipeline:tpl_sales"]').click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-fmau-fold="g:pipeline:tpl_sales"]').getAttribute('aria-expanded'), 'false');
    assert.ok(await height('[data-group="pipeline:tpl_sales"]>.fmau-fold-body') < 2, 'a folded group shows only its head');
    await page.locator('[data-fmau-fold="s:pipeline:tpl_install|scheduled"]').click();
    await page.waitForTimeout(400);
    assert.ok(await height('[data-stage-wrap="scheduled"]>.fmau-fold-body') < 2, 'a stage folds too');
    await shot(page, 'folded-1280');
    // Mounted again (another visit): still folded.
    await page.evaluate(() => { window.__app.destroy(); window.__app = window.FirstMateAutomations.mount(document.getElementById('host'), { orgId: 'org_test' }); return window.__app.ready; });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-fmau-fold="g:pipeline:tpl_sales"]').getAttribute('aria-expanded'), 'false');
    assert.ok(await height('[data-group="pipeline:tpl_sales"]>.fmau-fold-body') < 2);
    // A search looks inside folded groups.
    await page.locator('[data-fmau-text]').fill('Quote follow-up');
    await page.waitForTimeout(500);
    assert.ok(await height('[data-group="pipeline:tpl_sales"]>.fmau-fold-body') > 20, 'search shows matches in a folded group');
    await page.locator('[data-fmau-text]').fill('');
    await page.waitForTimeout(400);
    // Opening one inside a folded group unfolds it.
    await page.evaluate(() => window.__app.open('A-3MZW'));
    await page.waitForSelector('.fmau-item[data-item="A-3MZW"].open [data-fmau-words]');
    assert.equal(await page.locator('[data-fmau-fold="g:pipeline:tpl_sales"]').getAttribute('aria-expanded'), 'true');
    await page.evaluate(() => localStorage.clear());
  });
});

test('a ref in the address opens that automation; a stage asked for is marked', async () => {
  await withApp({ width: 1600, height: 1000 }, async (page) => {
    await page.waitForSelector('.fmau-item[data-item="A-6TJX"].open [data-fmau-words]');
    assert.ok(await page.locator('[data-group="pipeline:tpl_sales"]').evaluate((el) => el.classList.contains('focus')));
    assert.ok(await page.locator('[data-group="pipeline:tpl_sales"] .fmau-stage[data-stage="appointment"]').evaluate((el) => el.classList.contains('focus')));
  }, { focus: { ref: 'A-6TJX', template_id: 'tpl_sales', stage_id: 'appointment' } });
});

test('opening a low row scrolls the list itself so the opened item shows whole, roughly centred; a tall one keeps its head', async () => {
  // Settings › Automations at 1004×768 (what CRM settings gives it there), and a short list where the item is taller.
  for (const [viewport, label] of [[{ width: 1004, height: 768 }, '1004x768'], [{ width: 1004, height: 460 }, 'short list']]) {
    // On dev the opening had not got far when a fixed timer measured it (frames held back), so it centred a short item at the top:
    // 'slow' stretches the opening to show the scroll does not depend on how far it has got.
    const cases = [[0, 'no-preference'], [350, 'no-preference'], [900, 'no-preference'], [350, 'reduce'], [350, 'no-preference', 'reload'], [100, 'no-preference', '', 'slow']];
    for (const [delay, motion, reload, slow] of cases) await withApp(viewport, async (page, api) => {
      api.detailDelay = delay;
      await page.emulateMedia({ reducedMotion: motion });
      if (slow) await page.addStyleTag({ content: '.fmau-x{transition-duration:1.4s!important}' });
      // A background refresh while it opens (the assistant finishing a turn, the CRM telling it to reload) redraws the list.
      const during = reload ? () => page.evaluate(() => window.__app.reload()) : undefined;
      const m = await openLowRowAndMeasure(page, '', { during });
      assertRevealed(m, `${label}, detail after ${delay} ms, motion ${motion}${reload ? ', reloaded while opening' : ''}${slow ? ', slow opening' : ''}`);
      if (label === '1004x768' && !delay) await shot(page, 'reveal-1004');
    });
  }
});

test('in Settings beside its nav: the conversation narrows first, the header stays compact, the switch on the title line', async () => {
  // Settings › Automations at 1280 and 1600: the app gets what the portal nav and the settings nav leave (about 750 and 1080).
  for (const [viewport, width] of [[{ width: 1280, height: 800 }, 750], [{ width: 1600, height: 1000 }, 1080]]) {
    await withApp(viewport, async (page) => {
      await page.evaluate((w) => {
        const host = document.getElementById('host');
        host.style.cssText += `;width:${w}px;margin-left:${innerWidth - w}px;height:${innerHeight}px`;
        const title = document.querySelector('.fmau-row[data-ref="A-7K3Q"] .fmau-title');
        title.textContent = 'Text new leads within five minutes of arriving, so the first company to answer is us';
      }, width);
      await page.waitForTimeout(350);
      await shot(page, `settings-${viewport.width}`);
      const chat = await box(page, '.fma-ws-chat'), list = await box(page, '.fmau');
      if (width < 1100) assert.ok(chat.width <= 281, `the conversation narrows first (${chat.width})`);
      assert.ok(list.width >= width - 310, `the list keeps its room (${list.width} of ${width})`);
      assert.ok((await box(page, '.fmau-bar')).height < (width < 900 ? 84 : 48), 'the header is one row (two at the narrowest)');
      const title = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-title'), toggle = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-switch');
      assert.ok(Math.abs((toggle.y + toggle.height / 2) - (title.y + title.height / 2)) < 8 && toggle.x > title.x, 'the switch stays on the title line, after it');
      await shot(page, `settings-${viewport.width}`);
    }, { chat: true });
  }
});

test('the CRM scope lists only its own groups', async () => {
  await withApp({ width: 1280, height: 800 }, async (page) => {
    assert.deepEqual(await page.$$eval('.fmau-group', (groups) => groups.map((g) => g.dataset.group)), ['new_leads', 'pipeline:tpl_sales', 'pipeline:tpl_install', 'contacts']);
    await shot(page, 'crm-scope-1280');
  }, { scope: { groups: ['new_leads', 'pipeline', 'contacts'] } });
});

test('phone: one side at a time, the header fits, a row opens in place', async () => {
  await withApp({ width: 390, height: 844 }, async (page) => {
    const shown = () => page.evaluate(() => ['.fma-ws-chat', '.fma-ws-content'].map((s) => getComputedStyle(document.querySelector(`.fma-ws>${s}`)).display));
    assert.deepEqual(await shown(), ['none', 'block'], 'the list shows first');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `nothing is wider than the phone (${width})`);
    for (const selector of ['.fmau-search', '[data-fmau-missing]', '[data-fmau-new]', '.fmau-row[data-ref="A-7K3Q"] .fmau-switch']) {
      const b = await box(page, selector);
      assert.ok(b.x >= 0 && b.right <= 390, `${selector} fits (${b.x}..${b.right})`);
    }
    assert.deepEqual(await nativeControls(page), []);
    await shot(page, 'phone-390');
    await toggleChat(page);
    assert.deepEqual(await shown(), ['flex', 'none'], 'Ask the assistant shows the conversation');
    await shot(page, 'phone-390-conversation');
    await toggleChat(page);
    assert.deepEqual(await shown(), ['none', 'block']);
    await page.locator('.fmau-row[data-ref="A-K9MP"]').click();
    await page.waitForSelector('.fmau-item[data-item="A-K9MP"].open [data-fmau-words]');
    await page.waitForTimeout(700);
    const b = await box(page, '[data-fmau-expanded="A-K9MP"] [data-fmau-desc-input]');
    assert.ok(b.x >= 0 && b.right <= 390, 'the open one fits the phone');
    await shot(page, 'phone-390-expanded');
  });
});

test('the widgets: the list alone reports ticked refs; the detail alone shows one entry', async () => {
  await withApp({ width: 900, height: 800 }, async (page) => {
    const result = await page.evaluate(async () => {
      window.__app.destroy();
      const host = document.getElementById('host');
      const listEl = document.createElement('div'), detailEl = document.createElement('div');
      listEl.style.height = '420px'; detailEl.style.height = '420px';
      host.append(listEl, detailEl);
      const picked = [];
      const list = window.FirstMateAutomations.mountInventory(listEl, { orgId: 'org_test', filters: { missing: true }, onSelection: (refs) => picked.push(refs) });
      const one = window.FirstMateAutomations.mountDetail(detailEl, { orgId: 'org_test', ref: 'A-J4ES' });
      await Promise.all([list.ready, one.ready]);
      listEl.querySelector('.fmau-row [data-fmau-select]').click();
      return { rows: listEl.querySelectorAll('.fmau-row').length, picked, head: !!listEl.querySelector('.fmau-bar h2, [data-fmau-new]'), chat: !!document.querySelector('.fma-ws'), detail: detailEl.querySelector('[data-fmau-words]')?.textContent || '', ref: detailEl.querySelector('.fmau-card-head .fmau-ref')?.textContent };
    });
    assert.equal(result.rows, ACTIVE.filter((entry) => !entry.description).length, 'the list widget takes its filters from config');
    assert.equal(result.picked.at(-1).length, 1);
    assert.equal(result.head, false);
    assert.equal(result.chat, false, 'a widget draws no conversation');
    assert.match(result.detail, /When Angi sends a lead/);
    assert.equal(result.ref, 'A-J4ES');
  });
});
