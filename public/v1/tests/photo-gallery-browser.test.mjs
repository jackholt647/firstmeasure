import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { addGallery, header, tileIds } from './helpers/photo-gallery.mjs';

// The one gallery (libraries/view-kinds/photo-gallery.js; docs/architecture/feed-views.md, "Galleries") that a project's
// Photos, a contact, Docs, a channel's files and the trash all use, over a list its host has.

const libraries = new URL('../../libraries/', import.meta.url);
const PHONE = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1200, height: 820 } };
const svg = (hue) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="hsl(${hue},28%,62%)"/></svg>`;

/** `count` photos, two a day from the newest, in a gallery with `options` (a function run in the page). */
async function gallery(run, { device = DESKTOP, count = 6, perDay = 2, options = '({})' } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await (await browser.newContext(device)).newPage(), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('http://photos.test/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(pathname.slice('/libraries/'.length), libraries)) });
      if (pathname.startsWith('/media/')) return route.fulfill({ contentType: 'image/svg+xml', body: svg(Number(pathname.match(/\d+/)?.[0] || 0) * 29 % 360) });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:Arial,sans-serif}#tab{position:absolute;inset:0}</style><div id="tab"></div>' });
    });
    await page.goto('http://photos.test/');
    await page.evaluate(() => {
      const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      window.__APP = { userOrgId: 'org', userId: 'sam' };
      window.toasts = []; window.downloads = []; window.trashed = []; window.shown = [];
      window.Portal = { cfg: window.__APP, util: { escapeHtml }, ui: { showToast: (...args) => window.toasts.push(args) } };
      window.PlatformAPI = { media: { fileUrl: (org, id) => `/media/${id}.svg`, thumbnailUrl: (org, id) => `/media/${id}.svg`, imageUrl: (org, id) => `/media/${id}.svg` } };
      window.FirstMateMarkup = { loadMarkup: async () => [], downloadPhotoZip: async (photos, options) => { window.downloads.push([photos.map((photo) => photo.media_id), !!options.withMarkup]); } };
      window.photo = (i, day = 0, more = {}) => ({ id: `p${i}`, media_id: `p${i}`, content_type: 'image/jpeg', width: 600, height: 450, label: `Roof ${i}`, uploaded_at: new Date(Date.UTC(2026, 10, 17 - day, 15, 59 - i % 60)).toISOString(), uploaded_by_name: 'Sam Rivera', ...more });
    });
    await page.addScriptTag({ url: '/libraries/apps/photos/feed.js' });
    await addGallery(page);
    await page.evaluate(({ count: n, perDay: each, options: given }) => {
      window.photos = Array.from({ length: n }, (_, i) => window.photo(i, Math.floor(i / each)));
      window.gallery = window.FirstMatePhotoGallery.mount(document.querySelector('#tab'), { photos: window.photos, open: (photo, all) => window.shown.push([photo.media_id, all.map((one) => one.media_id)]), ...(0, eval)(given) });
    }, { count, perDay, options });
    await page.waitForTimeout(150);
    await run(page, { tile: (id) => page.locator(`.vkp-photo[data-photo="${id}"]`), act: (id) => page.locator(`.vkp-bar:not(.off) [data-id="${id}"]`) });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
const picked = (page) => page.evaluate(() => [...document.querySelectorAll('.vkp-photo.is-picked')].map((node) => node.dataset.photo).sort());
const scroller = (page, to) => page.evaluate((y) => { const node = document.querySelector('.fmvk-scroll'); if (y !== null) node.scrollTop = y; return Math.round(node.scrollTop); }, to ?? null);

test('photos stand by day under a count, and open with the others in the order shown', () => gallery(async (page, { tile }) => {
  assert.equal(await header(page), '6 photos');
  assert.deepEqual(await tileIds(page), ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(await page.locator('.fmvk-day').count(), 3);
  await tile('p2').locator('.vkp-open').click();
  assert.deepEqual(await page.evaluate(() => window.shown), [['p2', ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']]]);
}));

test('only the photos near the screen are on the page, however many there are', () => gallery(async (page) => {
  assert.equal(await header(page), '3,000 photos');
  const drawn = () => page.locator('.vkp-photo').count();
  assert.ok(await drawn() < 200, `drawn at the top: ${await drawn()}`);
  await scroller(page, 40000); await page.waitForTimeout(300);
  assert.ok(await drawn() < 200, `drawn further down: ${await drawn()}`);
  const first = (await tileIds(page))[0];
  assert.ok(Number(first.slice(1)) > 50, `further down the list: ${first}`);
}, { count: 3000, perDay: 20 }));

test('pinned photos leave their days for one group at the top, the last pinned first', () => gallery(async (page, { tile }) => {
  assert.deepEqual(await tileIds(page), ['p1', 'p4', 'p0', 'p2', 'p3', 'p5']);
  assert.equal((await page.locator('.fmvk-day').first().innerText()).trim().replace(/\s+/g, ' '), 'Pinned 2');
  await tile('p0').locator('.vkp-open').click();
  assert.deepEqual(await page.evaluate(() => window.shown.at(-1)), ['p0', ['p1', 'p4', 'p0', 'p2', 'p3', 'p5']], 'the viewer follows');
  await page.evaluate(() => { window.pins.set('p5', '2026-11-18T04:00:00Z'); window.gallery.draw(); });
  await page.waitForTimeout(500);
  assert.deepEqual((await tileIds(page)).slice(0, 3), ['p5', 'p1', 'p4']);
  await page.evaluate(() => { window.pins.clear(); window.gallery.draw(); });
  await page.waitForTimeout(500);
  assert.deepEqual(await tileIds(page), ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(await page.getByText('Pinned', { exact: true }).count(), 0);
}, { options: `(window.pins=new Map([['p4','2026-11-18T01:00:00Z'],['p1','2026-11-18T02:00:00Z']]),{pinned:photo=>window.pins.get(photo.media_id)||''})` }));

test('ticking photos floats one bar in without moving them; select all, the host\'s own actions, clear', () => gallery(async (page, { tile, act }) => {
  const place = () => tile('p3').boundingBox(), before = await place();
  assert.equal(await page.locator('.vkp-bar').count(), 0, 'no bar until something is selected');
  await tile('p3').hover(); await tile('p3').locator('.vkp-tick').click();
  await page.waitForSelector('.vkp-bar:not(.off)');
  await page.waitForTimeout(400);
  assert.deepEqual(await place(), before);
  assert.equal(await page.locator('.vkp-count').innerText(), '1 selected');
  const bar = await page.locator('.vkp-bar').boundingBox();
  assert.ok(bar.y > 700 && Math.abs(bar.x + bar.width / 2 - 600) < 12, `at the bottom, in the middle: ${JSON.stringify(bar)}`);
  const ids = await page.locator('.vkp-bar [data-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.id));
  for (const id of ['share_portal', 'download', 'select_all']) assert.ok(ids.includes(id), `${id} in ${ids}`);
  for (const button of await page.locator('.vkp-bar button').all()) assert.ok(await button.getAttribute('aria-label'), 'every button has a name');
  // While photos are being selected a click on another selects it, and Shift takes those between.
  await tile('p5').locator('.vkp-open').click();
  assert.deepEqual(await picked(page), ['p3', 'p5']);
  await tile('p8').locator('.vkp-open').click({ modifiers: ['Shift'] });
  assert.deepEqual(await picked(page), ['p3', 'p5', 'p6', 'p7', 'p8']);
  await act('download').click();
  await page.waitForFunction(() => window.downloads.length === 1);
  assert.deepEqual(await page.evaluate(() => [window.downloads[0][0].sort(), window.downloads[0][1]]), [['p3', 'p5', 'p6', 'p7', 'p8'], false]);
  await act('select_all').click();
  assert.equal(await page.locator('.vkp-count').innerText(), '24 selected');
  assert.equal(await act('select_all').count(), 0, 'nothing left to select');
  await act('share_portal').click();
  await page.waitForSelector('.vkp-bar.off', { state: 'attached' });
  assert.deepEqual(await page.evaluate(() => window.shared), 24);
  assert.deepEqual(await picked(page), []);
  await tile('p1').hover(); await tile('p1').locator('.vkp-tick').click();
  await page.keyboard.press('Escape');
  assert.deepEqual(await picked(page), [], 'Escape clears');
  assert.deepEqual(await page.evaluate(() => window.shown), [], 'nothing opened meanwhile');
}, { count: 24, perDay: 24, options: `({actions:photos=>[{id:'share_portal',label:'Share to Portal',icon:'fa-link',run:(chosen,tell)=>{window.shared=chosen.length;tell.clear();}}]})` }));

test('search and tags narrow it, and say how many of how many', () => gallery(async (page) => {
  await page.locator('.vkg-find input').fill('Roof 3');
  await page.waitForFunction(() => /1 \/ 6/.test(document.querySelector('.vkg-name').textContent));
  await page.waitForTimeout(400);
  assert.deepEqual(await tileIds(page), ['p3']);
  await page.locator('.vkg-find input').fill('nothing like it');
  await page.waitForFunction(() => /0 \/ 6/.test(document.querySelector('.vkg-name').textContent));
  await page.locator('.vkg-find input').press('Escape');
  await page.waitForFunction(() => document.querySelector('.vkg-name').textContent.trim() === '6 photos');
  await page.evaluate(() => window.gallery.set(window.photos.map((photo, i) => ({ ...photo, tags: i < 2 ? ['drone'] : [] }))));
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.locator('.vkg-chip[data-tag="drone"]').click();
  await page.waitForTimeout(500);
  assert.deepEqual(await tileIds(page), ['p0', 'p1']);
}));

test('a list read again draws only what differs: the same tiles, the same scroll, the same selection', () => gallery(async (page, { tile }) => {
  await scroller(page, 900); await page.waitForTimeout(250);
  const looked = await page.evaluate(() => [...document.querySelectorAll('.vkp-photo')].find((node) => { const { top, bottom } = node.getBoundingClientRect(); return top > 200 && bottom < 700; }).dataset.photo);
  await tile(looked).hover(); await tile(looked).locator('.vkp-tick').click();
  await page.evaluate((id) => { window.node = document.querySelector(`.vkp-photo[data-photo="${id}"]`); }, looked);
  const at = await tile(looked).boundingBox();
  await page.evaluate(() => window.gallery.set(window.photos.map((photo) => ({ ...photo }))));
  await page.waitForTimeout(200);
  assert.equal(await scroller(page), 900);
  await page.evaluate(() => window.gallery.set([window.photo(500, -1), ...window.photos]));
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate((id) => window.node === document.querySelector(`.vkp-photo[data-photo="${id}"]`), looked), true, 'the same tile');
  assert.ok(Math.abs((await tile(looked).boundingBox()).y - at.y) <= 1, 'a new photo at the top does not move what is looked at');
  assert.deepEqual(await picked(page), [looked]);
  assert.equal(await header(page), '121 photos');
}, { count: 120, perDay: 10 }));

test('with nothing in it: one line and one button, which is the only Upload', () => gallery(async (page) => {
  assert.equal(await page.locator('.vkg [data-slot-item=upload]').isVisible(), false);
  await page.locator('.vkp-go').click();
  assert.equal(await page.evaluate(() => window.uploads), 1);
  await page.evaluate(() => window.gallery.set([window.photo(1)]));
  await page.waitForSelector('.vkp-photo[data-photo=p1]');
  await page.locator('.vkg [data-slot-item=upload]').click();
  assert.equal(await page.evaluate(() => window.uploads), 2);
}, { count: 0, options: `(window.uploads=0,{upload:()=>{window.uploads++;}})` }));

test('a host without selection has no ticks, and a removed host leaves nothing behind', () => gallery(async (page, { tile }) => {
  await tile('p1').hover();
  assert.equal(await page.locator('.vkp-tick').count(), 0);
  await tile('p1').locator('.vkp-open').click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('.vkp-bar').count(), 0);
  assert.equal(await page.evaluate(() => window.shown.length), 1);
  await page.evaluate(() => window.gallery.destroy());
  assert.equal(await page.evaluate(() => document.querySelector('#tab').childElementCount), 0);
}, { options: '({select:false})' }));

test('on a phone: several photos a row, none past the edge; a long press selects and the bar fits', () => gallery(async (page, { tile }) => {
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.vkp-photo')].slice(0, 12).map((node) => { const { x, y, width } = node.getBoundingClientRect(); return { x, y, width }; }));
  assert.ok(boxes.filter((box) => Math.abs(box.y - boxes[0].y) < 1).length >= 2, `several a row: ${JSON.stringify(boxes.slice(0, 4))}`);
  assert.ok(boxes.every((box) => box.x >= 0 && box.x + box.width <= 390.5), 'nothing past the edge');
  const box = await tile('p0').boundingBox(), touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await page.waitForTimeout(650);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForSelector('.vkp-bar:not(.off)');
  await page.waitForTimeout(400);
  assert.deepEqual(await picked(page), ['p0']);
  assert.deepEqual(await page.evaluate(() => window.shown), [], 'the press did not open it');
  const bar = await page.locator('.vkp-bar').boundingBox();
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 390, JSON.stringify(bar));
}, { device: PHONE, count: 12, perDay: 12 }));
