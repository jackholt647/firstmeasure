// GP-198: the portal's confirm/alert/prompt (public/libraries/platform-ui/platform-ui.js) always opens in front.
// The portal's modal stack re-numbers its z-index (2147483200 + 20 per entry), which put a confirm opened from a
// guided setup's sheet (z-index 2147483250) under the sheet: only its dim showed. It now opens in the browser's top
// layer, and inside an open modal <dialog> so it is not inert there. doc-workflow awaits the answer.
// Runs the real library in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(new URL('../public/libraries/platform-ui/platform-ui.js', import.meta.url), 'utf8');
const WORKFLOW = readFileSync(new URL('../public/libraries/doc-workflow/firstmate-doc-workflow.js', import.meta.url), 'utf8');

// What the portal's modal stack does to a registered element (public/portal/scripts/core.js createModalManager).
const MODALS = `window.Portal = { modals: (() => {
  const stack = [];
  return {
    register(el, options) { stack.push({ el, options }); el.style.zIndex = String(2147483200 + 20 * stack.length); return { unregister() { stack.splice(stack.findIndex((e) => e.el === el), 1); } }; },
    isTop(el) { return stack.at(-1)?.el === el; }
  };
})() };`;

/** The visible confirm, and whether it is what a click on it reaches. */
function onTop(page) {
  return page.evaluate(() => {
    const dialog = [...document.querySelectorAll('.fm-dialog')].at(-1);
    if (!dialog) return { open: false };
    const box = dialog.getBoundingClientRect();
    const hits = [[.5, .2], [.5, .5], [.9, .85]].map(([x, y]) => document.elementFromPoint(box.left + box.width * x, box.top + box.height * y));
    return { open: true, front: hits.every((hit) => dialog.contains(hit)), owner: dialog.parentElement.parentElement.tagName };
  });
}

test('a confirm opens in front of a sheet the modal stack does not know about, and of a native modal dialog', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(`<!doctype html><html><head></head><body style="margin:0">
      <div id="sheet" style="position:fixed;inset:0;z-index:2147483250;background:#fff"><button id="regen">Regenerate</button></div>
      <dialog id="native" style="width:900px;height:600px"><button id="inner">Remove</button></dialog>
    </body></html>`);
    await page.addScriptTag({ content: MODALS });
    await page.addScriptTag({ content: SOURCE });
    await page.evaluate(() => { window.answers = []; window.ask = (text) => Promise.resolve(window.confirm(text)).then((value) => window.answers.push(value)); });

    // A guided setup's sheet: the stack gives the confirm 2147483220, under the sheet; the top layer wins anyway.
    await page.evaluate(() => { window.ask('Regenerate every line?'); });
    await page.waitForSelector('.fm-dialog');
    assert.deepEqual(await onTop(page), { open: true, front: true, owner: 'BODY' });
    await page.click('.fm-dialog [data-dialog-cancel]');
    await page.waitForFunction(() => window.answers.length === 1);
    assert.deepEqual(await page.evaluate(() => window.answers), [false]);
    assert.equal(await page.locator('.fm-dialog').count(), 0);

    // A native modal dialog (showModal) makes the rest of the page inert: the confirm goes inside it.
    await page.evaluate(() => document.getElementById('native').showModal());
    await page.focus('#inner');
    await page.evaluate(() => { window.ask('Remove this group?'); });
    await page.waitForSelector('.fm-dialog');
    assert.deepEqual(await onTop(page), { open: true, front: true, owner: 'DIALOG' });
    await page.click('.fm-dialog [data-dialog-ok]');
    await page.waitForFunction(() => window.answers.length === 2);
    assert.deepEqual(await page.evaluate(() => window.answers), [false, true]);
    assert.equal(await page.evaluate(() => document.getElementById('native').open), true, 'the host dialog stays open');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('doc-workflow waits for the portal confirm (a promise) before it acts', () => {
  // `!root.confirm(...)` on a promise is always false: the action ran without waiting for the answer.
  assert.deepEqual(WORKFLOW.match(/!\s*root\.confirm\(/g) || [], []);
  assert.ok((WORKFLOW.match(/await root\.confirm\(/g) || []).length >= 3);
});
