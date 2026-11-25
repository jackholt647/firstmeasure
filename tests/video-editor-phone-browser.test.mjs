// GP-264: the video editor on phones. Photos showed no video editing on a phone: the editor's layout was the desktop
// one squeezed into 390px, and where a browser could not record the viewer hid the Edit video button entirely. Runs
// the editor in Chromium with a clip recorded in the page: at 390x844 touch it opens full screen (Cancel / Save top
// bar, filmstrip trim, tool row with Draw), the trim handles and the pen work and Save hands back a clip that keeps
// both; with no MediaRecorder it still opens and says it cannot save; on a desktop the phone layout stays off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LIBRARY = readFileSync(new URL('../public/libraries/video-editor/firstmate-video-editor.js', import.meta.url), 'utf8');

// A 2 s clip with a moving square, recorded from a canvas so the test needs no media file.
async function recordClip(page){
  return page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    let frame = 0;
    const timer = setInterval(() => {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#fff';
      ctx.fillRect((frame++ * 4) % 300, 70, 20, 20);
    }, 33);
    recorder.start(100);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await new Promise((resolve) => { recorder.onstop = resolve; recorder.stop(); });
    clearInterval(timer);
    return URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
  });
}

async function openEditor(page, src){
  await page.evaluate((url) => {
    window.__saved = null;
    window.__editor = window.FirstMateVideoEditor.open({
      src: url,
      title: 'Roof walk',
      fileName: 'roof-walk.webm',
      onSave: async (file, meta) => { window.__saved = { size: file.size, type: file.type, name: file.name, meta }; }
    });
  }, src);
  await page.waitForSelector('.fm-video-editor.is-ready', { timeout: 20000 });
}

async function launch(){
  return chromium.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
}

test('phone: full-screen editor trims, draws and saves', async () => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"></body></html>');
    await page.addScriptTag({ content: LIBRARY });
    assert.equal(await page.evaluate(() => window.FirstMateVideoEditor.isSupported()), true);
    assert.equal(await page.evaluate(() => window.FirstMateVideoEditor.canExport()), true);
    await openEditor(page, await recordClip(page));

    const layout = await page.evaluate(() => {
      const el = document.querySelector('.fm-video-editor');
      const box = (selector) => { const node = selector === ':scope' ? el : el.querySelector(selector); const rect = node.getBoundingClientRect(); return { w: rect.width, h: rect.height, top: rect.top, bottom: rect.bottom, shown: getComputedStyle(node).display !== 'none' }; };
      return {
        phone: el.classList.contains('is-phone'),
        backdrop: el.dataset.fmWindowBackdrop,
        editor: box(':scope'),
        headSave: box('.fm-video-editor-head [data-ve-save]'),
        headCancel: box('.fm-video-editor-head [data-ve-cancel]'),
        close: box('[data-ve-close]'),
        foot: box('.fm-video-editor-foot'),
        canvas: box('[data-ve-canvas]'),
        track: box('[data-ve-track]'),
        tools: [...el.querySelectorAll('.fm-video-editor-tool')].map((node) => { const rect = node.getBoundingClientRect(); return { h: rect.height, right: rect.right, label: node.querySelector('span') && getComputedStyle(node.querySelector('span')).display !== 'none' }; }),
        notice: el.querySelector('[data-ve-notice]').hidden
      };
    });
    assert.ok(layout.phone, 'phone layout is on');
    assert.equal(layout.backdrop, 'off', "the portal's translucent modal scrim never repaints the phone editor (the viewer showed through)");
    assert.deepEqual([layout.editor.w, layout.editor.h], [390, 844], 'the editor fills the screen');
    assert.ok(layout.headSave.shown && layout.headCancel.shown, 'Save and Cancel are in the top bar');
    assert.ok(!layout.close.shown && !layout.foot.shown, 'the desktop close button and footer are hidden');
    assert.ok(layout.canvas.w >= 370, `the video spans the width (${layout.canvas.w}px)`);
    assert.ok(layout.canvas.bottom <= layout.track.top, 'the video sits above the filmstrip');
    assert.ok(layout.track.h >= 52, 'the filmstrip is tall enough to grab');
    assert.equal(layout.tools.length, 7, 'Crop, Rotate, Flip, Speed, Audio, Text, Draw');
    assert.ok(layout.tools.every((tool) => tool.h >= 44 && tool.label && tool.right <= 390), 'every tool is a labelled touch target on screen');
    assert.equal(layout.notice, true, 'no "cannot save" notice where saving works');

    // Trim: drag the start handle a third of the way along.
    const start = await page.locator('[data-ve-trim="start"]').boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + layout.track.w / 3, start.y + start.height / 2, { steps: 6 });
    await page.mouse.up();
    const trimStart = await page.evaluate(() => window.__editor.state.trimStart);
    assert.ok(trimStart > 0.4, `the start handle trims (${trimStart.toFixed(2)} s)`);

    // Draw: one stroke across the picture.
    await page.locator('[data-ve-tool="draw"]').click();
    assert.equal(await page.locator('.fm-video-editor-draw').count(), 1, 'Draw puts a pen layer over the video');
    // GP-269: black comes first and every swatch has a light ring, so black shows on the dark editor.
    const swatches = await page.locator('[data-ve-draw-color]').evaluateAll((nodes) => nodes.map((node) => ({ color: node.dataset.veDrawColor, ring: getComputedStyle(node).boxShadow })));
    assert.equal(swatches[0].color, '#111111', 'black is the first colour');
    assert.ok(swatches.every((swatch) => /rgba\(255, 255, 255/.test(swatch.ring)), 'every swatch has a light ring');
    const canvas = await page.locator('[data-ve-canvas]').boundingBox();
    await page.mouse.move(canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.6, { steps: 10 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__editor.state.strokes.length), 1, 'the stroke is kept');
    assert.equal(await page.locator('[data-ve-draw-undo]').isDisabled(), false, 'Undo is offered');

    await page.locator('.fm-video-editor-head [data-ve-save]').click();
    await page.waitForFunction(() => window.__saved, null, { timeout: 30000 });
    const saved = await page.evaluate(() => window.__saved);
    assert.ok(saved.size > 0, 'Save hands back a clip');
    assert.equal(saved.meta.edits.strokeCount, 1);
    assert.ok(saved.meta.edits.trim.start > 0.4, 'the clip keeps the trim');
    assert.equal(await page.locator('.fm-video-editor').count(), 0, 'the editor closes after saving');
  } finally {
    await browser.close();
  }
});

test('phone without MediaRecorder: the editor opens and says it cannot save', async () => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.setContent('<!doctype html><html><body style="margin:0"></body></html>');
    const src = await recordClip(page);
    await page.evaluate(() => { delete window.MediaRecorder; });
    await page.addScriptTag({ content: LIBRARY });
    assert.equal(await page.evaluate(() => window.FirstMateVideoEditor.isSupported()), true, 'the viewer keeps its Edit video button');
    assert.deepEqual(await page.evaluate(() => window.FirstMateVideoEditor.exportSupport()), { ok: false, reason: 'no_media_recorder' });
    await openEditor(page, src);
    assert.equal(await page.locator('[data-ve-notice]').isVisible(), true, 'the cannot-save notice shows');
    assert.match(await page.locator('[data-ve-notice]').innerText(), /can’t save edited videos/);
    assert.equal(await page.locator('.fm-video-editor-head [data-ve-save]').isDisabled(), true, 'Save is off');
    assert.equal(await page.locator('[data-ve-tool="draw"]').isVisible(), true, 'editing tools are still there');
  } finally {
    await browser.close();
  }
});

test('desktop: the phone layout stays off', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<!doctype html><html><body style="margin:0"></body></html>');
    await page.addScriptTag({ content: LIBRARY });
    await openEditor(page, await recordClip(page));
    const state = await page.evaluate(() => {
      const el = document.querySelector('.fm-video-editor');
      const shown = (selector) => getComputedStyle(el.querySelector(selector)).display !== 'none';
      return { phone: el.classList.contains('is-phone'), headSave: shown('.fm-video-editor-head [data-ve-save]'), footSave: shown('.fm-video-editor-foot [data-ve-save]'), close: shown('[data-ve-close]'), bigplay: shown('[data-ve-bigplay]') };
    });
    assert.deepEqual(state, { phone: false, headSave: false, footSave: true, close: true, bigplay: false });
  } finally {
    await browser.close();
  }
});
