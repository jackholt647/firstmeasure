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
<script src="/libraries/apps/automations/app.js"></script>
</head><body><div id="host"></div></body></html>`;

/** The inventory routes over a copy of the fixture: PATCH writes title, description and enabled, checking the revision. */
function server(){
  const entries = structuredClone(FIXTURE.entries);
  const patches = [];
  const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  return {
    patches,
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

async function withApp(viewport, run, mountOptions = {}){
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
      if (url.pathname.startsWith('/v1/')) return route.fulfill(api.handle(route.request()));
      try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto(`${ORIGIN}/`);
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
    if (!el.matches('.fmau-btn, .fmau-chip, .fm-select-list-trigger, .fmau-menu button')) found.push(`button ${el.outerHTML.slice(0, 100)}`);
  }
  return found;
});
const box = (page, selector) => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; });

test('desktop: conversation on the left and open, the list grouped where each automation lives, no native controls', async () => {
  await withApp({ width: 1600, height: 1000 }, async (page) => {
    const chat = await box(page, '.fma-ws>.fma-ws-chat'), content = await box(page, '.fma-ws>.fma-ws-content');
    assert.ok(chat.width > 300 && chat.x < content.x, `the conversation is open on the left (${chat.x}+${chat.width} vs ${content.x})`);
    assert.deepEqual(await page.$$eval('.fmau-group', (groups) => groups.map((g) => g.dataset.group)),
      ['new_leads', 'pipeline:tpl_sales', 'pipeline:tpl_install', 'contacts', 'organization', 'flows', 'connections'], 'groups in order: new leads, each pipeline, contacts, organization, flows, connections');
    assert.deepEqual(await page.$$eval('[data-group="pipeline:tpl_sales"] .fmau-stage', (stages) => stages.map((s) => s.textContent)), ['All stages', 'Appointment', 'Quote sent'], 'a pipeline lists its stages, every-stage ones first');
    assert.equal((await rows(page)).length, FIXTURE.entries.length);

    // A row: ref, title or "No title", description or a flagged "No description", the words, a switch beside the title.
    const untitled = page.locator('.fmau-row[data-ref="A-B8HC"]');
    assert.equal(await untitled.locator('.fmau-ref').innerText(), 'A-B8HC');
    assert.equal(await untitled.locator('.fmau-title.none').innerText(), 'No title');
    assert.equal(await untitled.locator('.fmau-desc.none').innerText(), 'No description');
    assert.match(await untitled.locator('.fmau-words').innerText(), /^When a lead enters Appointment: Text the customer/);
    const title = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-title'), toggle = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-switch'), list = await box(page, '.fmau-list');
    assert.ok(toggle.x - title.right < 24 && Math.abs((toggle.y + toggle.height / 2) - (title.y + title.height / 2)) < 8, 'the switch sits beside the title');
    assert.ok(list.right - toggle.right > 200, `the switch is not pinned to the far edge (${Math.round(list.right - toggle.right)}px from it)`);
    assert.deepEqual(await nativeControls(page), [], 'only our controls are drawn');
    assert.equal(await page.locator('.fmau .fm-select-list').count(), 3, 'every choice is a FirstMateSelectList');
    await shot(page, 'desktop-1600');
  });
});

test('filters: missing a description with its count, topic, on/off and text', async () => {
  await withApp({ width: 1280, height: 800 }, async (page) => {
    await shot(page, 'list-1280');
    const missing = FIXTURE.entries.filter((entry) => !entry.description).map((entry) => entry.ref);
    assert.equal(await page.locator('[data-fmau-missing-count]').innerText(), String(missing.length));
    await page.locator('[data-fmau-missing]').click();
    assert.deepEqual((await rows(page)).sort(), [...missing].sort());
    await page.locator('[data-fmau-missing]').click();

    // Topic, through the select list itself.
    await page.locator('[data-fmau-filter="topic"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Messages' }).first().click();
    assert.deepEqual((await rows(page)).sort(), FIXTURE.entries.filter((entry) => entry.topic === 'messages').map((entry) => entry.ref).sort());
    await shot(page, 'filters-1280');
    await page.locator('[data-fmau-filter="topic"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option', { hasText: 'Every topic' }).first().click();

    await page.locator('[data-fmau-filter="state"]').locator('xpath=..').locator('.fm-select-list-trigger').click();
    await page.locator('.fm-select-list-option:visible', { hasText: /^Off$/ }).first().click();
    assert.deepEqual((await rows(page)).sort(), FIXTURE.entries.filter((entry) => entry.enabled === false).map((entry) => entry.ref).sort());

    await page.locator('[data-fmau-text]').fill('angi');
    await page.waitForFunction(() => document.querySelectorAll('.fmau-row').length === 0);
    assert.match(await page.locator('.fmau-empty').innerText(), /Nothing matches/);
    await page.locator('[data-fmau-clear]').click();
    assert.equal((await rows(page)).length, FIXTURE.entries.length, 'Clear filters brings every row back');
    await page.locator('[data-fmau-text]').fill('A-J4ES');
    await page.waitForFunction(() => document.querySelectorAll('.fmau-row').length === 1);
    assert.deepEqual(await rows(page), ['A-J4ES'], 'a ref finds its automation');
  });
});

test('detail: the words, describe it, on and off, the raw declaration, and selected refs go with the conversation', async () => {
  await withApp({ width: 1280, height: 800 }, async (page, api) => {
    await page.locator('.fmau-row[data-ref="A-B8HC"]').click();
    await page.waitForSelector('[data-fmau-detail]:not([hidden]) [data-fmau-words]');
    const detail = page.locator('[data-fmau-detail]');
    assert.match(await detail.locator('[data-fmau-words]').innerText(), /When a lead enters Appointment[\s\S]*Text the customer “See you soon”/);
    assert.match(await detail.locator('.fmau-where').innerText(), /Sales › Appointment[\s\S]*Changed in Project Scopes/);
    assert.equal(await detail.locator('[data-fmau-raw]').getAttribute('open'), null, 'the declaration is folded');
    await detail.locator('[data-fmau-raw] summary').click();
    assert.match(await detail.locator('[data-fmau-raw] pre').innerText(), /"source_key": "scope:tpl_sales:node:appointment:binding:onReady:b_1"/);
    const listBox = await box(page, '.fmau-list'), detailBox = await box(page, '[data-fmau-detail]');
    assert.ok(listBox.width > 300 && detailBox.x > listBox.x, 'at 1280 the list stays beside the detail');
    assert.deepEqual(await nativeControls(page), []);
    await shot(page, 'detail-1280');

    await detail.locator('[data-fmau-title-input]').fill('Appointment text');
    await detail.locator('[data-fmau-desc-input]').fill('Texts the customer when an appointment is booked, so they know we are coming.');
    await detail.locator('[data-fmau-save]').click();
    await page.waitForFunction(() => document.querySelector('.fmau-row[data-ref="A-B8HC"] .fmau-title')?.textContent === 'Appointment text');
    assert.deepEqual(api.patches.at(-1), { ref: 'A-B8HC', title: 'Appointment text', description: 'Texts the customer when an appointment is booked, so they know we are coming.', revision: 31 }, 'describe sends the title, the description and the revision read');
    assert.equal(await page.locator('[data-fmau-missing-count]').innerText(), String(FIXTURE.entries.filter((entry) => !entry.description).length - 1));
    assert.match(await detail.locator('[data-fmau-status]').innerText(), /Saved/);

    // On and off from the row.
    await page.locator('.fmau-row[data-ref="A-7K3Q"] [data-fmau-toggle]').click();
    await page.waitForFunction(() => document.querySelector('.fmau-row[data-ref="A-7K3Q"]')?.classList.contains('off'));
    assert.deepEqual(api.patches.at(-1), { ref: 'A-7K3Q', enabled: false, revision: 12 });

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
    assert.deepEqual(await nativeControls(page), []);
  });
});

test('a ref in the address opens that automation; a stage asked for is marked', async () => {
  await withApp({ width: 1600, height: 1000 }, async (page) => {
    await page.waitForSelector('[data-fmau-detail]:not([hidden]) [data-fmau-words]');
    assert.equal(await page.locator('[data-fmau-detail] .fmau-detail-head .fmau-ref').innerText(), 'A-6TJX');
    assert.ok(await page.locator('[data-group="pipeline:tpl_sales"]').evaluate((el) => el.classList.contains('focus')));
    assert.ok(await page.locator('[data-group="pipeline:tpl_sales"] [data-stage="appointment"]').evaluate((el) => el.classList.contains('focus')));
  }, { focus: { ref: 'A-6TJX', template_id: 'tpl_sales', stage_id: 'appointment' } });
});

test('in Settings beside its nav: the conversation narrows first, and a wrapped title keeps its switch beside it', async () => {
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
      const chat = await box(page, '.fma-ws-chat'), list = await box(page, '.fmau');
      if (width < 1100) assert.ok(chat.width <= 291, `the conversation narrows first (${chat.width})`);
      assert.ok(list.width >= width - 320, `the list keeps its room (${list.width} of ${width})`);
      const title = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-title'), toggle = await box(page, '.fmau-row[data-ref="A-7K3Q"] .fmau-switch');
      if (width < 900) assert.ok(title.height > 24, 'the long title wraps');
      assert.ok(toggle.y < title.y + 12 && toggle.x > title.x, 'the switch stays on the title line, after it');
      await shot(page, `settings-${viewport.width}`);
    });
  }
});

test('the CRM scope lists only its own groups', async () => {
  await withApp({ width: 1280, height: 800 }, async (page) => {
    assert.deepEqual(await page.$$eval('.fmau-group', (groups) => groups.map((g) => g.dataset.group)), ['new_leads', 'pipeline:tpl_sales', 'pipeline:tpl_install', 'contacts']);
    await shot(page, 'crm-scope-1280');
  }, { scope: { groups: ['new_leads', 'pipeline', 'contacts'] } });
});

test('phone: one side at a time, filters fit, the detail replaces the list', async () => {
  await withApp({ width: 390, height: 844 }, async (page) => {
    const shown = () => page.evaluate(() => ['.fma-ws-chat', '.fma-ws-content'].map((s) => getComputedStyle(document.querySelector(`.fma-ws>${s}`)).display));
    assert.deepEqual(await shown(), ['none', 'block'], 'the list shows first');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `nothing is wider than the phone (${width})`);
    for (const selector of ['.fmau-search', '[data-fmau-missing]', '.fmau-row[data-ref="A-7K3Q"] .fmau-switch']) {
      const b = await box(page, selector);
      assert.ok(b.x >= 0 && b.right <= 390, `${selector} fits (${b.x}..${b.right})`);
    }
    assert.deepEqual(await nativeControls(page), []);
    await shot(page, 'phone-390');
    await page.locator('[data-fmau-chat-show]').click();
    assert.deepEqual(await shown(), ['flex', 'none'], 'Ask the assistant shows the conversation');
    await shot(page, 'phone-390-conversation');
    await page.locator('[data-fmau-chat-back]').click();
    assert.deepEqual(await shown(), ['none', 'block']);
    await page.locator('.fmau-row[data-ref="A-K9MP"]').click();
    await page.waitForSelector('[data-fmau-detail]:not([hidden]) [data-fmau-words]');
    assert.equal(await page.locator('.fmau-list').evaluate((el) => getComputedStyle(el).display), 'none', 'the detail takes the whole width');
    await shot(page, 'phone-390-detail');
    await page.locator('[data-fmau-close]').click();
    await page.waitForSelector('.fmau-list .fmau-row');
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
      return { rows: listEl.querySelectorAll('.fmau-row').length, picked, head: !!listEl.querySelector('.fmau-head'), chat: !!document.querySelector('.fma-ws'), detail: detailEl.querySelector('[data-fmau-words]')?.textContent || '' };
    });
    assert.equal(result.rows, FIXTURE.entries.filter((entry) => !entry.description).length, 'the list widget takes its filters from config');
    assert.equal(result.picked.at(-1).length, 1);
    assert.equal(result.head, false);
    assert.equal(result.chat, false, 'a widget draws no conversation');
    assert.match(result.detail, /When Angi sends a lead/);
  });
});
