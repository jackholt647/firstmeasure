// GP-238: resizing or moving a markup text box redraws the markup layer on every pointer move. The box's controls
// (move and resize handles, delete X, formatting bar) must not fade and pop in again on each redraw: they are drawn
// already showing and transitions are off while dragging, so they stay still. Runs the real library in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(process.env.MARKUP_SOURCE || new URL('../public/libraries/markup/firstmate-markup.js', import.meta.url), 'utf8');

const CONTROLS = '[data-markup-handle^="text-"],[data-markup-delete],[data-markup-format]';

async function open(browser) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<!doctype html><html><body style="margin:0"><div id="host" style="position:relative;width:900px;height:600px;margin:40px"></div></body></html>');
  await page.addScriptTag({ content: SOURCE });
  await page.evaluate(() => {
    const markup = new window.FirstMateMarkup.PhotoMarkup(document.getElementById('host'), {
      items: [{ id: 'text_1', type: 'text', x: 0.2, y: 0.3, width: 0.4, height: 0.12, text: 'This is a test of the text system', color: '#d92d20', size: 1.5, autoFit: false }]
    });
    markup.setActive(true);
    window.__markup = markup;
  });
  return { page, errors };
}

// What each control of the box looks like right now: running transitions and opacity.
const controls = page => page.evaluate(selector => [...document.querySelectorAll(selector)].map(el => ({
  name: el.dataset.markupHandle || (el.matches('[data-markup-delete]') ? 'delete' : 'format'),
  visible: el.classList.contains('text-control-visible'),
  opacity: getComputedStyle(el).opacity,
  running: el.getAnimations().length
})), CONTROLS);

test('a text box\'s controls stay still while it is resized and moved', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser);
    const box = await page.locator('.fm-photo-markup-text').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(400);
    const settled = await controls(page);
    assert.equal(settled.length, 4);
    assert.ok(settled.every(c => c.visible && c.opacity === '1' && !c.running), JSON.stringify(settled));

    for (const handle of ['text-size', 'text-move']) {
      const start = await page.locator(`[data-markup-handle="${handle}"]`).boundingBox();
      let x = start.x + start.width / 2, y = start.y + start.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let step = 0; step < 8; step += 1) {
        x += 9; y += 4;
        await page.mouse.move(x, y);
        assert.equal(await page.evaluate(() => document.querySelector('.fm-photo-markup-layer').classList.contains('is-dragging')), true);
        const now = await controls(page);
        assert.ok(now.every(c => c.visible && c.opacity === '1' && !c.running), `${handle} step ${step}: ${JSON.stringify(now)}`);
        assert.equal(await page.locator('.fm-photo-markup-text.is-hovered').count(), 1);
      }
      await page.mouse.up();
      assert.equal(await page.evaluate(() => document.querySelector('.fm-photo-markup-layer').classList.contains('is-dragging')), false);
      const after = await controls(page);
      // Letting go draws the layer once more; the controls are still showing, not fading in from nothing.
      assert.ok(after.every(c => c.visible && c.opacity === '1'), `${handle} after: ${JSON.stringify(after)}`);
    }
    const item = await page.evaluate(() => window.__markup.items[0]);
    assert.ok(item.width > 0.4 && item.x > 0.2, JSON.stringify(item));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
