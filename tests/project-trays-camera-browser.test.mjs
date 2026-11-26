// GP-259: on a phone the project window's bottom bar has the camera in its middle, a round button that opens the
// camera straight away; while the camera is open (fm:project-camera) the bar steps aside for the camera's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TRAYS = readFileSync(new URL('../public/libraries/project-trays/project-trays.js', import.meta.url));

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script src="/project-trays.js"></script></head><body style="margin:0">
<div id="shell" style="display:flex;flex-direction:column;height:100vh"><div class="r-modal-header" style="height:48px"></div><div class="r-preview" style="flex:1"></div></div>
<script>
window.__opened = 0; window.__available = true;
window.__trays = FirstMateProjectTrays.mount(document.getElementById('shell'), { orgId: 'org_1', getProject: () => ({ id: 'project_1' }),
  camera: { available: () => window.__available, open: () => { window.__opened++; } } });
</script></body></html>`;

async function phone(t, width = 412) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/project-trays.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(TRAYS); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 700, isMobile: width < 700 });
  await page.goto(`http://localhost:${server.address().port}/`);
  return page;
}

test('the camera sits in the middle of the phone bar, opens the camera, and the bar gives way while it is open', async (t) => {
  const page = await phone(t);
  const bar = await page.evaluate(() => [...document.querySelector('.fm-project-tray-tabs').children].map((button) => button.dataset.tray || (button.hasAttribute('data-tray-camera') ? 'camera' : '?')));
  const middle = bar.indexOf('camera');
  assert.ok(middle > 0, `camera in ${bar.join(',')}`);
  assert.equal(middle, Math.floor((bar.length - 1) / 2));
  const box = await page.locator('[data-tray-camera]').boundingBox();
  assert.ok(box.width >= 44 && Math.abs(box.width - box.height) < 1, 'a big round button');
  // Inside the bar, so nothing above it can cut its top off (Jack, GP-259).
  const barBox = await page.locator('.fm-project-tray-tabs').boundingBox();
  assert.ok(box.y >= barBox.y && box.y + box.height <= barBox.y + barBox.height + 0.5, `button ${JSON.stringify(box)} within bar ${JSON.stringify(barBox)}`);
  await page.locator('[data-tray-camera]').tap();
  assert.equal(await page.evaluate(() => window.__opened), 1);

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fm:project-camera', { detail: { open: true } })));
  assert.equal(await page.getAttribute('.fm-project-tray-tabs', 'data-camera'), 'true');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-project-tray-tabs')).opacity === '0');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fm:project-camera', { detail: { open: false } })));
  assert.equal(await page.getAttribute('.fm-project-tray-tabs', 'data-camera'), null);

  // No Photos here: no camera button.
  await page.evaluate(() => { window.__available = false; window.__trays.update(); });
  assert.equal(await page.locator('[data-tray-camera]').count(), 0);
});

// GP-292: not merely hidden, which a desktop header rule (window-shell.js) undid between To Do and Activity: not there.
test('a desktop window has no camera button, and gets it only while the window is a phone', async (t) => {
  const page = await phone(t, 1280);
  assert.equal(await page.locator('[data-tray-camera]').count(), 0);
  await page.evaluate(() => { document.querySelector('.r-modal-header').dataset.windowMobile = 'true'; });
  await page.waitForFunction(() => document.querySelector('.fm-project-tray-tabs[data-placement=footer] [data-tray-camera]'));
  await page.evaluate(() => { document.querySelector('.r-modal-header').dataset.windowMobile = 'false'; });
  await page.waitForFunction(() => !document.querySelector('[data-tray-camera]'));
  await page.evaluate(() => window.__trays.update());
  assert.equal(await page.locator('[data-tray-camera]').count(), 0);
});
