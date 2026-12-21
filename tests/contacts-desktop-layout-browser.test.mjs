// GP-497: on desktop My Contacts never scrolls sideways. The list fits the width it gets (the panel is narrower than
// the window when the assistant is docked): with room a row shows project chips, short of room the Projects column is
// a count that opens the projects as tiles under the row, and narrower still phone and email move under the name.
// Tiles show at least two columns at the reporter's width. Runs the real contacts app in Chromium against a stubbed
// portal, the list placed in a box as wide as the panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (file) => readFileSync(new URL(`../public/libraries/${file}`, import.meta.url), 'utf8');

const PORTAL_STUB = `
  window.__route = { tab:'contacts', contactView:window.__view };
  localStorage.setItem('fm_contacts_view_v2', window.__view);
  window.Portal = {
    cfg:{ orgId:'org_test' }, util:{ hasPerm:() => true }, ui:{ showToast(){} },
    appFlags:{ current:() => ({}), has:() => true, load:async () => {} },
    apps:{ registerPortalApp(app){ window.__contactsApp = app; }, unregisterPortalApp(){} },
    tabs:{ renderTabs(){}, activateTab(){} },
    navigation:{ read:() => ({ ...window.__route }), push(){}, replace(){}, backOrClose(){}, registerHandler(){ return () => {}; }, registerSchema(){} }
  };
  const people = ['Alexis Holloway','Avery Kelly','Blair Pruitt','Cameron Price'];
  const contacts = people.map((name, index) => ({ id:'contact_' + index, name, email:name.toLowerCase().replace(' ', '.') + '.1170@example.com', phone:'(513) 555-11' + (70 + index), ...(index === 1 ? { profile_media_id:'media_photo' } : {}) }));
  const documents = [];
  people.forEach((name, index) => { for (let n = 0; n < index + 1; n += 1) documents.push({ id:'project_' + index + '_' + n, data:{ title:name.split(' ')[1] + ' — Roof replacement ' + n, address:(417 + n) + ' McAlpin Avenue, Cincinnati, OH 45220', contacts:[{ id:'contact_' + index }] } }); });
  window.PlatformAPI = {
    projects:{ list:async () => ({ documents }) },
    contacts:{ listAll:async () => contacts, settings:async () => ({ settings:{ tags:[] } }) },
    media:{ thumbnailUrl:(org, id, size) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + (size || 800) + '" height="' + (size || 800) + '"><rect width="100%" height="100%" fill="#d93025"/></svg>') }
  };`;

async function open(browser, view, panelWidth){
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://contacts.test/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body style="margin:0"><main class="main"><div id="mainPanels" style="height:860px;overflow:auto"><div id="contactsRoot" style="width:${panelWidth}px;height:840px"></div></div></main></body></html>` }));
  await page.goto('https://contacts.test/portal/');
  await page.addScriptTag({ content: `window.__view = ${JSON.stringify(view)};` + PORTAL_STUB });
  await page.addScriptTag({ content: read('apps/contacts/app.js') });
  await page.waitForFunction(() => window.__contactsApp, null, { timeout: 5000 });
  await page.evaluate(() => window.__contactsApp.mount(document.getElementById('contactsRoot')));
  await page.waitForSelector(view === 'list' ? '.ct-table-row' : '.ct-card');
  return { page, errors };
}

const overflow = (page) => page.evaluate(() => {
  const body = document.querySelector('.ct-body'), panels = document.getElementById('mainPanels');
  return { body: body.scrollWidth - body.clientWidth, panels: panels.scrollWidth - panels.clientWidth };
});

// GP-699: My Contacts' page classes belong to it. The crew Today app also called its page .ct-shell and its tile text
// .ct-body, so once Today had loaded its padding, background and grid landed on My Contacts (the extra margin around
// the tiles). No other library may style these names.
test('no other library styles My Contacts page classes', () => {
  const root = fileURLToPath(new URL('../public/libraries/', import.meta.url));
  const clashes = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(js|css)$/.test(entry.name)) continue;
    const file = relative(root, join(entry.parentPath || entry.path, entry.name)).replaceAll('\\', '/');
    if (file.startsWith('apps/contacts/')) continue;
    const text = readFileSync(join(root, file), 'utf8');
    for (const name of ['ct-shell', 'ct-body', 'ct-top', 'ct-title', 'ct-grid', 'ct-card']) {
      if (new RegExp(`\\.${name}(?![\\w-])`).test(text)) clashes.push(`${file}: .${name}`);
    }
  }
  assert.deepEqual(clashes, []);
});

test('desktop list fits every width and collapses projects to a count that opens them', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    for (const width of [1400, 900, 620, 480]) {
      const { page, errors } = await open(browser, 'list', width);
      assert.deepEqual(await overflow(page), { body: 0, panels: 0 }, `no sideways scroll at ${width}px`);
      const shown = await page.evaluate(() => {
        const row = document.querySelectorAll('.ct-table-row')[3], visible = (selector) => !!row.querySelector(selector)?.getClientRects().length;
        return { chips: visible('.ct-list-projects .ct-chip'), count: visible('.ct-list-count button'), email: visible('.ct-list-email'), line: visible('.ct-list-line') };
      });
      if (width >= 1400) assert.deepEqual(shown, { chips: true, count: false, email: true, line: false }, 'wide: chips');
      else if (width >= 620) assert.deepEqual(shown, { chips: false, count: true, email: true, line: false }, `${width}px: a project count`);
      else assert.deepEqual(shown, { chips: false, count: true, email: false, line: true }, `${width}px: phone and email under the name`);
      if (width === 900) {
        // Cameron Price has four projects: the count opens them as tiles under the row, and closes them again.
        const row = page.locator('.ct-table-row').filter({ hasText: 'Cameron Price' });
        await row.locator('.ct-list-count button').click();
        const opened = page.locator('.ct-table-row').filter({ hasText: 'Cameron Price' });
        assert.equal(await opened.locator('.ct-list-drawer .ct-project-row').count(), 4);
        assert.equal(await opened.locator('.ct-list-count button').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await overflow(page), { body: 0, panels: 0 }, 'opened projects fit too');
        await opened.locator('.ct-list-count button').click();
        assert.equal(await page.locator('.ct-list-drawer').count(), 0);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('desktop tiles: two columns at the reporter width, projects as a short list', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await open(browser, 'tiles', 620);
    assert.deepEqual(await overflow(page), { body: 0, panels: 0 });
    const tiles = await page.evaluate(() => ({
      columns: getComputedStyle(document.querySelector('.ct-grid')).gridTemplateColumns.split(' ').length,
      rows: [...document.querySelectorAll('.ct-card')].map((card) => card.querySelectorAll('.ct-project-list > *').length),
      more: document.querySelector('.ct-card:last-child .ct-more')?.textContent.replace(/\s+/g, ' ').trim()
    }));
    assert.ok(tiles.columns >= 2, `at least two columns (got ${tiles.columns})`);
    // GP-699: the same header and tile measures as My Projects (projects/viewer.js .v-title h1 and .v-grid).
    const measures = await page.evaluate(() => {
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      return { title: style('.ct-title h2').fontSize, gap: style('.ct-grid').gap, min: style('.ct-grid').gridTemplateColumns, shell: style('.ct-shell').padding };
    });
    assert.deepEqual({ title: measures.title, gap: measures.gap, shell: measures.shell }, { title: '26px', gap: '16px', shell: '0px' });
    assert.deepEqual(tiles.rows, [1, 2, 3, 3], 'up to three entries, no empty placeholders');
    assert.match(tiles.more, /2 more/);
    // GP-571: one avatar (the profile photo when there is one, never a second big picture) and the whole phone number.
    const faces = await page.evaluate(() => [...document.querySelectorAll('.ct-card')].map((card) => {
      const phone = card.querySelector('.ct-card-phone'), avatar = card.querySelector('.ct-avatar').getBoundingClientRect();
      return { images: card.querySelectorAll('img').length, photo: !!card.querySelector('img.ct-avatar-photo'), avatar: Math.round(avatar.width), phoneCut: phone.scrollWidth > phone.clientWidth || phone.getBoundingClientRect().right > card.getBoundingClientRect().right };
    }));
    assert.deepEqual(faces.map((face) => face.images), [0, 1, 0, 0], 'only the avatar is a picture');
    assert.equal(faces[1].photo, true, 'the profile photo is the avatar');
    for (const face of faces) { assert.ok(face.avatar >= 44, `avatar ${face.avatar}px`); assert.equal(face.phoneCut, false, 'the phone number is not cut off'); }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-568: sorting is one icon (no "Manage view" words) that opens Sort by and Order side by side; a choice applies
// at once, keeps the menu open, is remembered, and a click outside closes the menu.
test('desktop sort menu: one icon, sort by and order side by side, applied at once', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await open(browser, 'list', 1400);
    const names = () => page.evaluate(() => [...document.querySelectorAll('.ct-table-row .ct-list-contact strong')].map((node) => node.textContent.trim()));
    const toggle = await page.evaluate(() => { const summary = document.querySelector('[data-ct-manage] > summary'); return { text: summary.innerText.trim(), label: summary.getAttribute('aria-label') }; });
    assert.deepEqual(toggle, { text: '', label: 'Sort: Name, A to Z' });
    await page.click('[data-ct-manage] > summary');
    const columns = await page.evaluate(() => [...document.querySelectorAll('.ct-sort-col')].map((col) => ({ top: Math.round(col.getBoundingClientRect().top), options: [...col.querySelectorAll('.ct-sort-option')].map((o) => o.textContent.trim()) })));
    assert.deepEqual(columns.map((col) => col.options), [['Name', 'Recent activity', 'Project count'], ['A to Z', 'Z to A']]);
    assert.equal(columns[0].top, columns[1].top, 'the two columns sit side by side');

    await page.click('[data-ct-sort=projects]');
    assert.deepEqual(await names(), ['Cameron Price', 'Blair Pruitt', 'Avery Kelly', 'Alexis Holloway'], 'project count starts with the most');
    assert.equal(await page.evaluate(() => document.querySelector('[data-ct-manage]').open), true, 'the menu stays open');
    await page.click('[data-ct-sort-dir=asc]');
    assert.deepEqual(await names(), ['Alexis Holloway', 'Avery Kelly', 'Blair Pruitt', 'Cameron Price']);
    await page.click('[data-ct-sort=name]');
    await page.click('[data-ct-sort-dir=desc]');
    assert.deepEqual(await names(), ['Cameron Price', 'Blair Pruitt', 'Avery Kelly', 'Alexis Holloway']);
    const stored = await page.evaluate(() => [localStorage.getItem('fm_contacts_sort_v1'), localStorage.getItem('fm_contacts_sort_dir_v1'), document.querySelector('[data-ct-manage] > summary').getAttribute('aria-label')]);
    assert.deepEqual(stored, ['name', 'desc', 'Sort: Name, Z to A']);

    await page.mouse.click(700, 600);
    assert.equal(await page.evaluate(() => document.querySelector('[data-ct-manage]').open), false, 'a click outside closes it');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
