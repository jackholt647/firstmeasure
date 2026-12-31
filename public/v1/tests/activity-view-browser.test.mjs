import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Activity by time, by project and by person (libraries/view-kinds/activity.js; docs/architecture/feed-views.md,
// "Activity"), over made-up rows as the server sends them.

const libraries = new URL('../../libraries/', import.meta.url);

async function activity(run, { layout = 'list', width = 1000, pages = 1 } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width, height: 760 } })).newPage(), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('http://activity.test/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(pathname.slice('/libraries/'.length), libraries)) });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}#tab{position:absolute;inset:0;container:vk/inline-size}</style><div id="tab"></div>' });
    });
    await page.goto('http://activity.test/');
    // Whole sentences, as the language library makes them: a plural is one of its two forms.
    await page.evaluate(() => { window.PlatformLanguage = { ensure(){}, locale: () => 'en-US', text: (_space, _key, message, values = {}) => message.replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_all, name, one, other) => (values[name] === 1 ? one : other).replace('#', values[name])).replace(/\{(\w+)\}/g, (_all, name) => values[name]) }; });
    for (const file of ['platform-ui/platform-ui.js', 'view-kinds/view-kinds.js', 'view-kinds/activity.js']) await page.addScriptTag({ url: `/libraries/${file}` });
    await page.evaluate(({ first, count }) => {
      const at = (minutes) => new Date(Date.now() - 3 * 86_400_000 - minutes * 60_000).toISOString();
      const row = (id, minutes, type, more = {}) => ({ id, at: at(minutes), type, by: 'person', actor_id: 'alex', actor_name: 'Alex Reed', project_id: 'oak', project_title: 'Oak Street', detail: {}, fold: `${id}`, fold_until: at(minutes), count: 1, ...more });
      const line = (items) => ({ ...items[0], count: items.length, items, ...(new Set(items.map((item) => item.project_id)).size > 1 ? { project_id: '', project_title: '' } : {}) });
      const elm = { project_id: 'elm', project_title: 'Elm Street' };
      window.rows = [
        line([row('n1', 1, 'project.note.created', { words: 'Gate code <changed>' })]),
        line([row('d1', 2, 'document.created', { by: '', actor_id: '', actor_name: '', document_title: 'Work order' }), row('d2', 3, 'document.created', { by: '', actor_id: '', actor_name: '', document_title: 'Work order', ...elm })]),
        ...[10, 11, 12, 13].map((minutes) => line([row(`s${minutes}`, minutes, 'work.node.completed', { subject: `Step ${minutes}` })])),
        line([row('p1', 20, 'portal.visited', { by: 'customer', actor_id: '', actor_name: '', customer_name: 'Priya Shah', ...elm })])
      ];
      window.reads = 0; window.opened = []; window.definition = { layout: first };
      const read = async ({ cursor }) => {
        window.reads++;
        const at_ = Number(cursor || 0), rows = at_ === 0 ? window.rows : [line([row(`x${at_}`, 100 + at_, 'work.node.completed', { subject: `Older ${at_}` })])];
        return { rows, next: at_ + 1 < count ? String(at_ + 1) : '' };
      };
      window.view = window.FirstMateViewKinds.mount(document.querySelector('#tab'), { orgId: 'org', kind: 'activity', surface: 'app', scope: {}, definition: () => window.definition, search: () => '', read, open: { project: (...args) => window.opened.push(args) } });
    }, { first: layout, count: pages });
    await page.waitForSelector('.vka-item');
    await run(page, {
      groups: () => page.evaluate(() => [...document.querySelectorAll('.vka-group')].map((group) => [group.querySelector('.vka-name').textContent, [...group.querySelectorAll('.vka-item')].filter((item) => item.getBoundingClientRect().height && getComputedStyle(item).visibility !== 'hidden').map((item) => item.querySelector('.vka-main').textContent)])),
      show: (next) => page.evaluate((value) => { window.definition = { layout: value }; window.view.update(); }, next)
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

test('by time: one line for what an import made, and a note says what it says', () => activity(async (page) => {
  assert.deepEqual(await page.locator('.vka-item > .vka-row .vka-main').allTextContents(), ['Alex Reed wrote a noteGate code <changed>', 'Work order was made · 2 times', 'Alex Reed finished Step 10', 'Alex Reed finished Step 11', 'Alex Reed finished Step 12', 'Alex Reed finished Step 13', 'Priya Shah opened their portal']);
  assert.equal(await page.locator('.vka-group').count(), 0);
}));

test('by project: each job once, a line of several jobs under each of them, and the rest on a press', () => activity(async (page, { groups, show }) => {
  assert.deepEqual(await groups(), [
    ['Oak Street', ['Alex Reed wrote a noteGate code <changed>', 'Work order was made', 'Alex Reed finished Step 10']],
    ['Elm Street', ['Work order was made', 'Priya Shah opened their portal']]
  ]);
  const more = page.locator('[data-more]');
  assert.equal((await more.textContent()).trim(), 'Show 3 more');
  await more.click(); await page.waitForTimeout(450);
  assert.equal((await groups())[0][1].length, 6);
  await more.click(); await page.waitForTimeout(450);
  assert.equal((await groups())[0][1].length, 3);
  await page.locator('.vka-name', { hasText: 'Elm Street' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), [['elm']]);
  // Another layout of what is read already asks for nothing.
  const before = await page.evaluate(() => window.reads);
  await show('people'); assert.deepEqual((await groups()).map(([name, lines]) => [name, lines.length]), [['Alex Reed', 3], ['No name recorded', 1], ['Customers', 1]]);
  await show('list'); assert.equal(await page.locator('.vka-item').count(), 7);
  assert.equal(await page.evaluate(() => window.reads), before);
}, { layout: 'projects' }));

test('by project: short groups do not read the whole history; the rest is asked for', () => activity(async (page) => {
  await page.locator('[data-earlier]:visible').waitFor();
  const reads = await page.evaluate(() => window.reads);
  assert.ok(reads <= 6, `read ${reads} pages by itself`);
  await page.locator('[data-earlier]').click(); await page.waitForTimeout(400);
  assert.ok(await page.evaluate(() => window.reads) > reads);
}, { layout: 'projects', pages: 40 }));

test('a narrow place keeps names and lines inside it', () => activity(async (page) => {
  assert.equal(await page.evaluate(() => { const scroll = document.querySelector('.fmvk-scroll'); return scroll.scrollWidth - scroll.clientWidth; }), 0);
}, { layout: 'projects', width: 300 }));
