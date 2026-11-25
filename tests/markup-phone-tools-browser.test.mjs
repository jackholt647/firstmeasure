// GP-261: the phone viewer's markup is one row along the bottom (Text, Arrow, Draw, Colour, More) and More opens a
// sheet with circle, rectangle, segmented line, timestamp, stickers, colour and thickness. Every new item type must
// draw in the layer and in downloads (drawMarkupItems), and the desktop column must not change. The viewer shows a
// blurred thumbnail until the full image has loaded. Runs the real library in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(process.env.MARKUP_SOURCE || new URL('../public/libraries/markup/firstmate-markup.js', import.meta.url), 'utf8');
const PORTAL = 'window.Portal={util:{injectCSS:(id,css)=>{let s=document.getElementById(id);if(!s){s=document.createElement("style");s.id=id;document.head.appendChild(s);}s.textContent=css;}}};';
const ITEMS = [
  { id: 'r', type: 'rect', x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.3, color: '#ff0000', size: 3 },
  { id: 'e', type: 'ellipse', x1: 0.6, y1: 0.1, x2: 0.9, y2: 0.4, color: '#00ff00', size: 3 },
  { id: 'l', type: 'polyline', points: [{ x: 0.1, y: 0.8 }, { x: 0.5, y: 0.6 }, { x: 0.9, y: 0.8 }], color: '#0000ff', size: 3 },
  { id: 's', type: 'sticker', sticker: 'warning', color: '#f59e0b', x: 0.45, y: 0.4, width: 0.1, height: 0.15 }
];

// Serves a page with three photo tiles; full images answer after `delay` ms, thumbnails at once.
async function viewerPage(browser, { mobile = true, delay = 0 } = {}) {
  const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<canvas id="c"></canvas>');
  const jpeg = Buffer.from((await page.evaluate(() => {
    const canvas = document.getElementById('c');
    canvas.width = 800; canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#336699'; ctx.fillRect(0, 0, 800, 600);
    return canvas.toDataURL('image/jpeg', 0.8);
  })).split(',')[1], 'base64');
  await page.route('http://viewer.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/full/')) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg, headers: { 'cache-control': 'no-store' } });
    }
    if (path.startsWith('/thumb/')) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg });
    return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">${[0, 1, 2].map((i) => `<button class="tile" data-i="${i}" style="width:120px;height:120px;padding:0;border:0"><img src="/thumb/${i}" style="width:100%;height:100%;object-fit:cover"></button>`).join('')}</body></html>` });
  });
  await page.goto('http://viewer.test/');
  await page.addScriptTag({ content: PORTAL });
  await page.addScriptTag({ content: SOURCE });
  await page.evaluate(() => {
    const photos = [0, 1, 2].map((i) => ({ id: `p${i}`, src: `/full/${i}`, thumb: `/thumb/${i}`, mime_type: 'image/jpeg', taken_at: '2026-11-20T15:42:00Z' }));
    document.querySelectorAll('.tile').forEach((tile) => tile.addEventListener('click', () => {
      window.__viewer = window.FirstMateMarkup.openPhotoViewer({ photos, index: Number(tile.dataset.i), onTagsChange: async ({ tags }) => ({ tags }) });
    }));
  });
  return { page, errors, context };
}

test('new markup items draw in the layer and in downloads', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host" style="position:relative;width:800px;height:600px"></div></body></html>');
    await page.addScriptTag({ content: SOURCE });
    const result = await page.evaluate((items) => {
      const markup = new window.FirstMateMarkup.PhotoMarkup(document.getElementById('host'), { items });
      markup.setActive(true);
      const layer = markup.layer;
      const canvas = document.createElement('canvas');
      canvas.width = 800; canvas.height = 600;
      const ctx = canvas.getContext('2d');
      window.FirstMateMarkup.drawMarkupItems(ctx, items, 800, 600);
      const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
      return {
        rect: !!layer.querySelector('rect[data-markup-id="r"]'),
        ellipse: !!layer.querySelector('ellipse[data-markup-id="e"]'),
        line: !!layer.querySelector('path[data-markup-id="l"]'),
        sticker: !!layer.querySelector('.fm-photo-markup-sticker[data-markup-id="s"] svg'),
        handles: layer.querySelectorAll('[data-markup-handle="shape-start"],[data-markup-handle="shape-end"]').length,
        joints: layer.querySelectorAll('[data-markup-handle="joint"]').length,
        rectEdge: pixel(80, 100),
        ellipseEdge: pixel(481, 150),
        lineMid: pixel(400, 360),
        stickerMid: pixel(400, 285)
      };
    }, ITEMS);
    assert.deepEqual([result.rect, result.ellipse, result.line, result.sticker], [true, true, true, true]);
    assert.equal(result.handles, 4);
    assert.equal(result.joints, 3);
    assert.ok(result.rectEdge[0] > 200 && result.rectEdge[3] > 200, `rect ${result.rectEdge}`);
    assert.ok(result.ellipseEdge[1] > 200 && result.ellipseEdge[3] > 200, `ellipse ${result.ellipseEdge}`);
    assert.ok(result.lineMid[2] > 200 && result.lineMid[3] > 200, `line ${result.lineMid}`);
    assert.ok(result.stickerMid[3] > 200, `sticker ${result.stickerMid}`);
    // The eraser takes a rectangle by its outline.
    const box = await page.locator('#host').boundingBox();
    await page.evaluate(() => document.querySelector('[data-markup-tool="eraser"]').click());
    await page.mouse.move(box.x + 80, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 120, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the phone viewer opens from the tile with a blurred thumbnail and loads the photo over it', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser, { delay: 900 });
    await page.locator('.tile[data-i="1"]').tap();
    await page.waitForTimeout(120);
    const loading = await page.evaluate(() => {
      const el = document.querySelector('.fm-photo-modal');
      const placeholder = el.querySelector('[data-photo-placeholder]');
      return { loading: el.classList.contains('image-loading'), hidden: placeholder.hidden, src: placeholder.getAttribute('src'), filter: getComputedStyle(placeholder).filter };
    });
    assert.equal(loading.loading, true);
    assert.equal(loading.hidden, false);
    assert.match(loading.src, /\/thumb\/1$/);
    assert.match(loading.filter, /blur/);
    await page.waitForFunction(() => !document.querySelector('.fm-photo-modal').classList.contains('image-loading'), null, { timeout: 5000 });
    await page.waitForTimeout(500);
    const loaded = await page.evaluate(() => {
      const el = document.querySelector('.fm-photo-modal');
      return { placeholder: el.querySelector('[data-photo-placeholder]').hidden, opacity: getComputedStyle(el.querySelector('[data-photo-img]')).opacity, zooming: el.classList.contains('zoom-opening'), animation: getComputedStyle(el).animationName };
    });
    assert.deepEqual(loaded, { placeholder: true, opacity: '1', zooming: false, animation: 'none' });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// GP-271: the phone header is ⋯, Tags, X as plain white icons (no glass circles); Tags opens the details sheet's tag
// editor; the edit pen is white, not grey. Desktop keeps tags in its side column and shows no Tags button.
test('phone header is ⋯, Tags, X in white and Tags edits the item\'s tags', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser);
    await page.locator('.tile[data-i="0"]').tap();
    await page.waitForFunction(() => !document.querySelector('.fm-photo-modal').classList.contains('image-loading'), null, { timeout: 5000 });
    const header = await page.evaluate(() => {
      const el = document.querySelector('.fm-photo-modal');
      const visible = [...el.querySelectorAll('.fm-photo-top .fm-photo-iconbtn')].filter((b) => b.offsetParent);
      const style = (node) => getComputedStyle(node);
      return {
        order: visible.map((b) => b.matches('[data-photo-actions]') ? 'more' : b.matches('[data-photo-tags-toggle]') ? 'tags' : b.matches('[data-photo-close]') ? 'close' : 'other'),
        colors: [...new Set(visible.map((b) => style(b).color))],
        backgrounds: [...new Set(visible.map((b) => style(b).backgroundColor))],
        borders: [...new Set(visible.map((b) => style(b).borderTopWidth))],
        pen: style(el.querySelector('[data-markup-toggle]')).color
      };
    });
    assert.deepEqual(header, { order: ['more', 'tags', 'close'], colors: ['rgb(255, 255, 255)'], backgrounds: ['rgba(0, 0, 0, 0)'], borders: ['0px'], pen: 'rgb(255, 255, 255)' });
    await page.locator('[data-photo-tags-toggle]').tap();
    const menu = page.locator('[data-photo-tags-menu]');
    assert.equal(await menu.evaluate((node) => node.classList.contains('visible')), true);
    await menu.locator('[data-photo-tag-input]').fill('Gutter');
    await menu.locator('[data-photo-tag-add]').tap();
    await page.waitForFunction(() => document.querySelector('[data-photo-tags-menu] [data-photo-tag-remove="gutter"]'));
    const tags = await page.evaluate(() => ({ viewer: window.__viewer.current().tags, side: !!document.querySelector('[data-photo-side] [data-photo-tag-remove="gutter"]') }));
    assert.deepEqual(tags, { viewer: ['gutter'], side: true });
    await page.keyboard.press('Escape');
    assert.equal(await menu.evaluate((node) => node.classList.contains('visible')), false);
    assert.deepEqual(errors, []);
    const desktop = await viewerPage(browser, { mobile: false });
    await desktop.page.locator('.tile[data-i="0"]').click();
    assert.equal(await desktop.page.locator('[data-photo-tags-toggle]').isVisible(), false);
  } finally {
    await browser.close();
  }
});

test('phone markup is a bottom row with a More sheet; the desktop column has neither', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser);
    await page.locator('.tile[data-i="0"]').tap();
    await page.waitForFunction(() => !document.querySelector('.fm-photo-modal')?.classList.contains('image-loading'));
    await page.locator('[data-markup-toggle]').tap();
    await page.waitForTimeout(350);
    const row = await page.evaluate(() => [...document.querySelectorAll('.r-proposal-markupdock .r-proposal-markup-tools > *')]
      .filter((node) => getComputedStyle(node).display !== 'none' && getComputedStyle(node).position !== 'absolute')
      .map((node) => ({ label: node.textContent.trim(), x: node.getBoundingClientRect().x }))
      .sort((a, b) => a.x - b.x).map((node) => node.label));
    assert.deepEqual(row, ['Text', 'Arrow', 'Draw', 'Colour', 'More']);
    const bar = await page.locator('.r-proposal-markupdock').boundingBox();
    assert.ok(bar.width > 380 && bar.y + bar.height >= 840, JSON.stringify(bar));

    await page.locator('[data-markup-more-toggle]').tap();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.querySelector('.fm-markup-more').classList.contains('is-open')), true);
    await page.locator('.fm-markup-more [data-markup-sticker="check"]').tap();
    await page.waitForTimeout(400);
    await page.locator('[data-markup-more-toggle]').tap();
    await page.waitForTimeout(400);
    await page.locator('.fm-markup-more [data-markup-timestamp]').tap();
    await page.locator('[data-markup-more-toggle]').tap();
    await page.waitForTimeout(400);
    await page.locator('.fm-markup-more [data-markup-tool="polyline"]').tap();
    await page.waitForTimeout(400);
    const layer = await page.locator('.fm-photo-markup-layer').boundingBox();
    for (const [fx, fy] of [[0.1, 0.2], [0.3, 0.3], [0.5, 0.2]]) await page.touchscreen.tap(layer.x + layer.width * fx, layer.y + layer.height * fy);
    await page.touchscreen.tap(layer.x + layer.width * 0.5, layer.y + layer.height * 0.2);
    const items = await page.evaluate(() => window.__viewer.markup.items.map((item) => ({ type: item.type, sticker: item.sticker, points: item.points?.length, text: item.text })));
    assert.deepEqual(items.map((item) => item.type), ['sticker', 'text', 'polyline']);
    assert.equal(items[0].sticker, 'check');
    assert.match(items[1].text, /2026/);
    assert.equal(items[2].points, 3);
    assert.equal(await page.evaluate(() => window.__viewer.markup.polylineId), '');
    assert.deepEqual(errors, []);

    const desktop = await viewerPage(browser, { mobile: false });
    await desktop.page.locator('.tile[data-i="0"]').click();
    await desktop.page.waitForFunction(() => !document.querySelector('.fm-photo-modal')?.classList.contains('image-loading'));
    await desktop.page.locator('[data-markup-toggle]').click();
    const hidden = await desktop.page.evaluate(() => ({
      labels: [...document.querySelectorAll('.r-proposal-markup-label')].every((node) => getComputedStyle(node).display === 'none'),
      more: getComputedStyle(document.querySelector('[data-markup-more-toggle]')).display,
      sheet: getComputedStyle(document.querySelector('.fm-markup-more')).display
    }));
    assert.deepEqual(hidden, { labels: true, more: 'none', sheet: 'none' });
    assert.deepEqual(desktop.errors, []);
  } finally {
    await browser.close();
  }
});

test('quick markup (the camera\'s pen) has the phone row and hands its items to onDone', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser);
    const result = await page.evaluate(async () => {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:600px';
      document.body.appendChild(host);
      let done = null, cancelled = false;
      const quick = window.FirstMateMarkup.mountQuickMarkup(host, { src: '/thumb/0', placeholder: '/thumb/0', onDone: (items) => { done = items; }, onCancel: () => { cancelled = true; } });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const labels = [...host.querySelectorAll('.r-proposal-markup-tools > *')].filter((node) => getComputedStyle(node).display !== 'none' && getComputedStyle(node).position !== 'absolute').map((node) => node.textContent.trim());
      quick.editor.placeSticker('star');
      host.querySelector('[data-markup-toggle]').click();
      const left = host.children.length;
      quick.destroy();
      return { labels, done: done?.map((item) => item.sticker), cancelled, left, after: host.children.length };
    });
    assert.deepEqual(result.labels.sort(), ['Arrow', 'Colour', 'Draw', 'More', 'Text']);
    assert.deepEqual(result.done, ['star']);
    assert.equal(result.cancelled, false);
    assert.equal(result.left, 1);
    assert.equal(result.after, 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// GP-259: on a phone a video's Edit video button floats over the stage beside Details. It once sat in the stage's
// flex row, which pushed the video 21px left and the button off the right edge once the video had loaded.
test('the phone viewer shows Edit video on screen without moving the video', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser);
    await page.evaluate(() => {
      window.FirstMateVideoEditor = { isSupported: () => true, open: () => null };
      window.__viewer = window.FirstMateMarkup.openPhotoViewer({ photos: [{ id: 'v1', src: '/full/video.webm', mime_type: 'video/webm', media_type: 'video' }], index: 0 });
    });
    await page.waitForSelector('.fm-photo-modal.video-active [data-video-edit]', { state: 'visible' });
    const box = await page.evaluate(() => {
      const dock = document.querySelector('.fm-photo-modal [data-video-editdock]');
      const button = dock.querySelector('[data-video-edit]').getBoundingClientRect();
      return { position: getComputedStyle(dock).position, left: button.left, right: button.right, width: innerWidth, label: dock.textContent.trim() };
    });
    assert.equal(box.position, 'absolute');
    assert.ok(box.left >= 0 && box.right <= box.width, `on screen: ${JSON.stringify(box)}`);
    assert.match(box.label, /Edit video/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-259: the More sheet's Crop / Rotate / Adjust open the photo editor at once; Save bakes a quarter turn, the crop and
// the colours into a new JPEG beside the original and moves the photo's markup onto it.
test('the photo editor crops, turns and adjusts, then saves an edited copy with the markup moved', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await viewerPage(browser);
    await page.evaluate(() => {
      window.__uploads = []; window.__saves = [];
      window.__APP = { userOrgId: 'org_1' };
      window.PlatformAPI = { media: {
        saveMarkup: async (org, id, layer, data) => { window.__saves.push({ id, items: data.items }); return { ok: true }; },
        getMarkup: async () => ({ layer: { data: { items: [{ id: 'a', type: 'arrow', x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.4, color: '#f00', size: 2 }] } } }),
        upload: async (org, file) => { const bitmap = await createImageBitmap(file); window.__uploads.push({ type: file.type, width: bitmap.width, height: bitmap.height }); return { media: { id: 'media_new' } }; },
        referenceFromUpload: (upload) => ({ media_id: upload.media.id, src: '/full/9', thumb: '/thumb/9' })
      } };
      window.__viewer = window.FirstMateMarkup.openPhotoViewer({ photos: [{ id: 'p0', media_id: 'media_0', src: '/full/0', thumb: '/thumb/0', mime_type: 'image/jpeg', media_type: 'image' }], index: 0 });
    });
    await page.waitForFunction(() => window.__viewer.markup?.items?.length === 1);
    await page.locator('.fm-photo-modal [data-markup-toggle]').first().tap();
    await page.locator('[data-markup-more-toggle]').first().tap();
    await page.locator('[data-markup-photo-edit-tool="rotate"]').tap();
    await page.waitForSelector('.fm-pe[data-tool="rotate"]');
    await page.locator('[data-pe-rotate="1"]').tap();
    await page.waitForFunction(() => { const c = document.querySelector('.fm-pe canvas'); return c && c.height > c.width; });
    await page.locator('[data-pe-tab="crop"]').tap();
    await page.locator('[data-pe-ratio="square"]').tap();
    await page.locator('[data-pe-tab="adjust"]').tap();
    await page.locator('[data-pe-adjust="saturation"]').tap();
    await page.locator('[data-pe-range]').evaluate((range) => { range.value = '-100'; range.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await page.textContent('[data-pe-value="saturation"]'), '-100');
    await page.locator('[data-pe-save]').tap();
    await page.waitForFunction(() => window.__uploads.length === 1 && window.__saves.some((save) => save.id === 'media_new'));
    const [upload] = await page.evaluate(() => window.__uploads);
    assert.equal(upload.type, 'image/jpeg');
    assert.equal(upload.width, upload.height, 'a square crop');
    assert.ok(upload.width >= 590 && upload.width <= 600, `the short side of an 800x600 photo: ${upload.width}`);
    const moved = (await page.evaluate(() => window.__saves.find((save) => save.id === 'media_new'))).items[0];
    assert.ok(moved.x1 > 0.5, `the arrow turned with the photo: ${JSON.stringify(moved)}`);
    // The pure helpers: a quarter turn maps the top-left corner to the top-right.
    const turned = await page.evaluate(() => window.FirstMateMarkup.transformMarkupItems([{ type: 'arrow', x1: 0, y1: 0, x2: 0.5, y2: 0.5 }], 1));
    assert.deepEqual([turned[0].x1, turned[0].y1], [1, 0]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
