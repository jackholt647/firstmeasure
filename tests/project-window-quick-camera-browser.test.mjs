// The project camera from a card or map pin (FM-559, GP-278): the project window opens on its Photos tab and, once
// its project is open, starts the window's own camera, the Photos tab's (the one the project's camera button opens,
// with every mode, tags and markup), never a second, bare camera over the window. Opening it again for a window that
// is already open starts the camera there again.
// Runs public/libraries/window-manager/project-windows.js in headless Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url));
const FILES = {
  '/camera-capture.js': read('public/libraries/camera-capture/camera-capture.js'),
  '/project-windows.js': read('public/libraries/window-manager/project-windows.js')
};

// The portal: a workspace, a stub window controller and the shared camera (which must stay unused).
const PORTAL = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script>
window.Portal = { cfg: { orgId: 'org_test' }, ui: { showToast() {} }, routeState: { get: () => ({}), set() {} }, modules: { request: { openProject() {} } } };
window.FirstMateWindows = { attach: () => ({ state: { mode: 'modal', visible: true }, destroy() {}, rebindChrome() {}, setVisible() {}, setMode() {}, focus() {}, restore() {}, refresh() {} }) };
</script>
<script src="/camera-capture.js"></script><script src="/project-windows.js"></script></head>
<body style="margin:0"><main class="main" id="mainPanels"></main></body></html>`;
// A project window's document: records each time its own camera is asked to open.
const CHILD = `<!doctype html><html><body><script>window.__cameraOpened = 0;
window.Portal = { modules: { request: { openCamera: () => { window.__cameraOpened += 1; return Promise.resolve(true); } } } };</script></body></html>`;

async function phone(t) {
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (FILES[path]) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(FILES[path]); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url.includes('projectWindow=') ? CHILD : PORTAL);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport: { width: 433, height: 814 }, hasTouch: true, isMobile: true });
  await page.goto(`http://localhost:${server.address().port}/`);
  return page;
}

const OPEN = () => {
  const record = FirstMateProjectWindows.open({ id: 'project_one', title: 'Bill Testo' }, { camera: { projectId: 'project_one', title: 'Bill Testo' } });
  window.__record = record;
  return { tab: record.options.tab, camera: 'camera' in record.options, topCamera: !!document.querySelector('.fmc-shell'), booting: !!record.frame.getAttribute('src') };
};
// The window's document has booted and its project opened.
const CHILD_READY = async () => {
  const record = window.__record;
  await new Promise((resolve) => { if (record.frame.contentDocument?.readyState === 'complete' && 'Portal' in record.frame.contentWindow) resolve(); else record.frame.addEventListener('load', resolve, { once: true }); });
  window.__opened = [];
  FirstMateProjectWindows.ready(record.token, record.frame.contentWindow, { openProject: (project, options) => { window.__opened.push(options.tab); return Promise.resolve(project); }, close: () => true });
  await record.ready;
  return window.__opened;
};
const cameraOpened = (page) => page.evaluate(() => window.__record.frame.contentWindow.__cameraOpened);

test('the camera opens the project window on Photos and starts that window\'s own camera', async (t) => {
  const page = await phone(t);
  assert.deepEqual(await page.evaluate(OPEN), { tab: 'photos', camera: false, topCamera: false, booting: true });
  assert.deepEqual(await page.evaluate(CHILD_READY), ['photos'], 'the window opened its project on the Photos tab');
  await page.waitForFunction(() => window.__record.frame.contentWindow.__cameraOpened === 1, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => !!document.querySelector('.fmc-shell')), false, 'no second camera over the window');

  // The same project's camera again, with its window open: the window comes forward and its camera opens again.
  const again = await page.evaluate(() => { const record = FirstMateProjectWindows.open({ id: 'project_one' }, { camera: { projectId: 'project_one' } }); return record === window.__record; });
  assert.equal(again, true);
  await page.waitForFunction(() => window.__record.frame.contentWindow.__cameraOpened === 2, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => FirstMateProjectWindows.size), 1);
});

test('a window closed before its project opened starts no camera', async (t) => {
  const page = await phone(t);
  await page.evaluate(OPEN);
  await page.evaluate(() => FirstMateProjectWindows.closed(window.__record.token));
  assert.equal(await page.evaluate(() => FirstMateProjectWindows.size), 0);
  assert.equal(await page.evaluate(() => !!document.querySelector('.fmc-shell')), false);
});
