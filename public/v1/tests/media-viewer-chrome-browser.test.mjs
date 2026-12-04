import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';

// GP-215: the shared media viewer's header shows only the title (the pager says which item), its three-dots menu sits
// beside the close button, a viewer opened inside a project has no project row, the tag pills share a row,
// and a click on page chrome marked data-media-viewer-keep (the project window's details tray and its toggle) leaves
// it open and on top while any other click outside still closes it.
// GP-499: pills are tags only (no type pill); the uploader row shows when it was uploaded, and the file's own facts
// (name, file name, uploaded, taken, dimensions) sit behind the (i) beside it, with no name heading in the side panel; a
// photo still called by its file name is titled by what it is.
test('media viewer chrome stays simple and survives the details tray toggle', async () => {
  const source = await readFile(new URL('../../libraries/markup/firstmate-markup.js', import.meta.url), 'utf8');
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#526a8d"/></svg>';
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">'
    + '<button id="toggle" data-media-viewer-keep style="position:fixed;left:4px;top:4px;width:60px;height:30px">Tray</button>'
    + '<button id="other" style="position:fixed;left:4px;top:60px;width:60px;height:30px">Other</button>'
    + '<div id="panel" style="position:fixed;left:100px;top:0;right:0;bottom:0"></div></body></html>';
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    res.setHeader('Content-Type', path === '/markup.js' ? 'text/javascript' : path === '/image.svg' ? 'image/svg+xml' : path.startsWith('/v1/') ? 'application/json' : 'text/html');
    res.end(path === '/markup.js' ? source : path === '/image.svg' ? image : path.startsWith('/v1/') ? '{}' : html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, ...(process.env.CHROME_PATH ? {} : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(() => {
      window.__APP = { userOrgId: 'org', userId: 'me' };
      // The portal's modal stack, reduced: a press on a registered element raises it.
      const stack = [];
      const refresh = () => stack.forEach((entry, index) => { entry.el.style.zIndex = String(1000 + index * 20); });
      const raise = (entry) => { stack.splice(stack.indexOf(entry), 1); stack.push(entry); refresh(); };
      window.Portal = {
        util: { injectCSS: (id, css) => { const style = document.createElement('style'); style.id = id; style.textContent = css; document.head.append(style); } },
        modals: {
          register(el, options = {}) {
            const entry = { el, options };
            stack.push(entry); refresh();
            el.addEventListener('mousedown', () => raise(entry), true);
            return { el, bringToFront: () => raise(entry), isTop: () => stack[stack.length - 1] === entry, unregister: () => { stack.splice(stack.indexOf(entry), 1); refresh(); }, close: () => options.onClose?.() };
          }
        }
      };
      window.PlatformAPI = { media: { getMarkup: async () => ({ layer: { data: { items: [] } } }) } };
      // The project window, itself a modal it raises when pressed, with the tray toggle in it.
      const win = document.createElement('div');
      win.id = 'win'; win.style.cssText = 'position:fixed;inset:0;pointer-events:none';
      document.body.append(win);
      Portal.modals.register(win);
      win.append(document.getElementById('toggle'), document.getElementById('other'));
      for (const id of ['toggle', 'other']) document.getElementById(id).style.pointerEvents = 'auto';
    });
    await page.addScriptTag({ url: '/markup.js' });
    const open = (projectLinkEnabled) => page.evaluate((projectLinkEnabled) => {
      window.viewerClosed = false;
      const photo = (id, title) => ({ id, media_id: id, url: '/image.svg', src: '/image.svg', title, tags: ['roof_report'], uploaded_by_name: 'John Doe', metadata: { tags: ['roof_report'], uploaded_at: '2026-12-04T15:00:00.000Z', taken_at: '2025-06-23T14:22:00.000Z' } });
      window.viewer = FirstMateMarkup.openMediaViewer({
        photos: [photo('a', 'Roof Measurement Report'), photo('b', 'Second'), { ...photo('c', ''), label: 'slateline-antique-slate-combo-opt2.avif', file_name: 'slateline-antique-slate-combo-opt2.avif' }],
        index: 0,
        project: { id: 'project_1', title: '101 Wilde Oak Trail', address: '101 Wilde Oak Trail' },
        boundsTarget: document.getElementById('panel'),
        projectLinkEnabled,
        onClose: () => { window.viewerClosed = true; }
      });
    }, projectLinkEnabled);

    await open(false);
    const viewer = page.locator('.fm-photo-modal');
    await viewer.waitFor();
    assert.equal(await viewer.locator('.fm-photo-title').innerText(), 'Roof Measurement Report', 'the header is the title alone');
    assert.equal(await viewer.locator('[data-photo-sub]').count(), 0);
    assert.equal(await viewer.locator('[data-photo-counter]').innerText(), '1 / 3', 'the pager still says which item');
    const order = await viewer.locator('.fm-photo-actions > *').evaluateAll((nodes) => nodes.map((node) => {
      if (node.matches('.fm-photo-tags-wrap')) return 'tags';
      if (node.matches('.fm-photo-actions-wrap')) return 'menu';
      return ['mediaToolbar', 'mediaPager', 'mediaStripToggle', 'mediaInfo', 'photoClose'].find((key) => key in node.dataset) || node.className;
    }));
    assert.deepEqual(order, ['mediaToolbar', 'fmv-sep', 'mediaPager', 'mediaStripToggle', 'mediaInfo', 'menu', 'tags', 'photoClose'], 'the three dots sit beside the close button');
    assert.equal(await viewer.locator('[data-photo-project]').isVisible(), false, 'inside the project, its window already names it');
    assert.equal(await viewer.locator('.fmv-chip').count(), 0, 'no type, size or dimension pills');
    const pillTops = await viewer.locator('.fmv-pills .fm-photo-tag').evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
    assert.equal(pillTops.length, 1, `the tag pill shown: ${pillTops}`);
    const uploadedText = await page.evaluate(() => window.FirstMateMarkup.formatDateTime('2026-12-04T15:00:00.000Z'));
    const takenText = await page.evaluate(() => window.FirstMateMarkup.formatDateTime('2025-06-23T14:22:00.000Z'));
    assert.equal(await viewer.locator('[data-photo-uploaded]').innerText(), uploadedText, 'under the uploader: when it was uploaded, not taken');
    assert.equal(await viewer.locator('[data-media-facts]').isVisible(), false, 'details start closed');
    await viewer.locator('[data-media-facts-toggle]').click();
    const facts = async () => Object.fromEntries(await viewer.locator('[data-media-facts] dt').evaluateAll((nodes) => nodes.map((dt) => [dt.textContent, dt.nextElementSibling.textContent])));
    await page.waitForFunction(() => document.querySelector('[data-media-facts]')?.textContent.includes('400'));
    assert.equal(await viewer.locator('[data-photo-side-title]').isVisible(), false, 'a photo has no big name in the side panel');
    assert.deepEqual(await facts(), { Name: 'Roof Measurement Report', Uploaded: uploadedText, Taken: takenText, Dimensions: '400 × 300' }, 'the (i) opens the file facts');
    await page.keyboard.press('ArrowRight');
    assert.equal(await viewer.locator('[data-photo-counter]').innerText(), '2 / 3', 'arrow keys still page');
    await page.keyboard.press('ArrowRight');
    assert.equal(await viewer.locator('.fm-photo-title').innerText(), 'Photo', 'a photo still called by its file name is titled by what it is');
    assert.equal(await viewer.locator('[data-media-facts]').isVisible(), true, 'details stay open while paging');
    assert.equal((await facts())['File name'], 'slateline-antique-slate-combo-opt2.avif', 'the file name is in its details');

    await page.locator('#toggle').click();
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => window.viewerClosed), false, 'the details tray toggle leaves the viewer open');
    assert.equal(await page.evaluate(() => Number(viewer.el.style.zIndex) > Number(document.getElementById('win').style.zIndex)), true, 'and above the window that raised itself');
    await page.locator('#other').click();
    assert.equal(await page.evaluate(() => window.viewerClosed), true, 'any other click outside still closes it');

    await open(true);
    await viewer.waitFor();
    assert.equal(await viewer.locator('button[data-photo-project]').isVisible(), true, 'opened outside the project, the row links to it');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
