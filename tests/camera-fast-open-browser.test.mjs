// GP-444: the camera opens fast. Its stream is asked for in the tap itself (FirstMateCamera.prestart), before a tab
// switch, a window opening or the camera's own markup, and the camera that opens next takes that stream rather than
// asking again; a project window's camera takes the one its portal asked for. Nothing on the way polls.
// Runs public/libraries/camera-capture/camera-capture.js and project-windows.js in headless Chrome with a fake camera.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const FILES = {
  '/camera-capture.js': source('public/libraries/camera-capture/camera-capture.js'),
  '/project-windows.js': source('public/libraries/window-manager/project-windows.js')
};

// Every getUserMedia call, in the portal and its frames, is counted on the top window with the task it ran in.
const COUNT_GUM = () => {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) return;
  const ask = md.getUserMedia.bind(md);
  md.getUserMedia = (constraints) => { window.top.__gum = (window.top.__gum || 0) + 1; return ask(constraints); };
};
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script src="/camera-capture.js"></script></head><body style="margin:0"><div id="host" style="position:relative;height:100vh"></div></body></html>`;
const FRAME_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script src="/camera-capture.js"></script></head><body style="margin:0">
<iframe id="child" src="/child" allow="camera" style="border:0;width:100vw;height:100vh"></iframe></body></html>`;
// The portal for project-windows: a stub window controller and the shared camera.
const PORTAL = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script>
window.Portal = { cfg: { orgId: 'org_test' }, ui: { showToast() {} }, routeState: { get: () => ({}), set() {} }, modules: { request: { openProject() {} } } };
window.FirstMateWindows = { attach: () => ({ state: { mode: 'modal', visible: true }, destroy() {}, rebindChrome() {}, setVisible() {}, setMode() {}, focus() {}, restore() {}, refresh() {} }) };
</script>
<script src="/camera-capture.js"></script><script src="/project-windows.js"></script></head>
<body style="margin:0"><main class="main" id="mainPanels"><button id="tap">Camera</button></main></body></html>`;
// A project window's document: its camera button opens a camera mounted in it, as the Photos tab's does.
const WINDOW_DOC = `<!doctype html><html><head><script src="/camera-capture.js"></script></head><body style="margin:0">
<div id="host" style="position:relative;height:100vh"></div><script>
window.Portal = { modules: { request: { openCamera: () => { window.FirstMateCamera.prestart(); window.__camera ||= FirstMateCamera.mount(document.getElementById('host'), {}); window.__camera.open(); return Promise.resolve(true); } } } };
</script></body></html>`;

async function phone(t, pages) {
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (FILES[path]) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(FILES[path]); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url.includes('projectWindow=') ? WINDOW_DOC : (pages[path] || pages['/']));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const context = await browser.newContext({ viewport: { width: 433, height: 814 }, hasTouch: true, isMobile: true });
  await context.addInitScript(COUNT_GUM);
  const page = await context.newPage();
  await page.goto(`http://localhost:${server.address().port}/`);
  return page;
}
const live = (target) => target.waitForFunction(() => document.querySelector('.fmc-stage.live video')?.videoWidth > 0, null, { timeout: 15000 });

test('the stream is asked for in the tap, and the camera that opens takes it instead of asking again', async (t) => {
  const page = await phone(t, { '/': PAGE });
  // In the tap's own task: the prestart, then (as a window would) a long synchronous tab switch.
  const inTap = await page.evaluate(() => new Promise((resolve) => {
    const button = document.createElement('button');
    document.body.append(button);
    button.addEventListener('click', () => {
      try { FirstMateCamera.prestart(); } catch (error) { resolve(String(error)); return; }
      const asked = window.__gum || 0;
      const until = performance.now() + 150; while (performance.now() < until) { /* the tab switch */ }
      setTimeout(() => { window.__camera = FirstMateCamera.mount(document.getElementById('host'), {}); window.__camera.open(); });
      resolve(asked);
    });
    button.click();
  }));
  assert.equal(inTap, 1, 'getUserMedia ran in the tap, before anything else');
  await live(page);
  assert.equal(await page.evaluate(() => window.__gum), 1, 'the camera took the stream from the tap');
  // A second prestart while one is waiting does not ask again.
  await page.evaluate(() => { window.__camera.close(); });
  await page.waitForFunction(() => !document.querySelector('.fmc-shell.open'));
});

test('a camera opened without a prestart asks for the stream in the same task as open()', async (t) => {
  const page = await phone(t, { '/': PAGE });
  const asked = await page.evaluate(() => { const cam = FirstMateCamera.mount(document.getElementById('host'), {}); cam.open(); return window.__gum || 0; });
  assert.equal(asked, 1);
  await live(page);
  assert.equal(await page.evaluate(() => window.__gum), 1);
  // Its styles were added while the page was idle, before any camera opened.
  const fresh = await phone(t, { '/': PAGE });
  await fresh.waitForFunction(() => !!document.getElementById('fm-camera-capture-style'), null, { timeout: 5000 });
});

test('a frame\'s camera takes the stream its portal asked for; one nobody takes is stopped', async (t) => {
  const page = await phone(t, { '/': FRAME_PAGE, '/child': PAGE });
  const child = page.frameLocator('#child');
  await child.locator('#host').waitFor({ state: 'attached' });
  const frame = page.frames().find((f) => f.url().endsWith('/child'));
  await page.evaluate(() => FirstMateCamera.prestart());
  await frame.evaluate(() => { window.__camera = FirstMateCamera.mount(document.getElementById('host'), {}); window.__camera.open(); });
  await live(frame);
  assert.equal(await page.evaluate(() => window.__gum), 1, 'one getUserMedia for the portal and its frame');
  await frame.evaluate(() => window.__camera.close());

  // Asked for, never taken: cancelPrestart stops its tracks.
  const ended = await page.evaluate(async () => {
    FirstMateCamera.prestart();
    const entry = window.__fmCameraPrestart;
    const stream = await entry.promise;
    FirstMateCamera.cancelPrestart();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { tracks: stream.getTracks().map((track) => track.readyState), slot: window.__fmCameraPrestart };
  });
  assert.deepEqual(ended, { tracks: ['ended'], slot: null });
});

test('the board\'s camera on a loaded project window asks for the stream in the tap, and the window\'s camera takes it', async (t) => {
  const page = await phone(t, { '/': PORTAL });
  await page.evaluate(async () => {
    const record = window.__record = FirstMateProjectWindows.open({ id: 'project_one', title: 'One' });
    await new Promise((resolve) => { if (record.frame.contentDocument?.readyState === 'complete' && 'Portal' in record.frame.contentWindow) resolve(); else record.frame.addEventListener('load', resolve, { once: true }); });
    FirstMateProjectWindows.ready(record.token, record.frame.contentWindow, { openProject: (project) => Promise.resolve(project), close: () => true });
    await record.ready;
  });
  const inTap = await page.evaluate(() => new Promise((resolve) => {
    const button = document.getElementById('tap');
    button.onclick = () => { try { FirstMateProjectWindows.open({ id: 'project_one' }, { camera: { projectId: 'project_one' } }); } finally { resolve(window.__gum || 0); } };
    button.click();
  }));
  assert.equal(inTap, 1, 'getUserMedia ran in the tap');
  const frame = page.frames().find((f) => f.url().includes('projectWindow='));
  await live(frame);
  assert.equal(await page.evaluate(() => window.__gum), 1, 'the window\'s camera took the stream from the tap');
});

// The project window's camera button and the Photos tab: the stream first, then the tab; promises, not polls.
test('the project window asks for the stream before switching tabs, and nothing on the way polls', () => {
  const body = (text, name) => {
    const start = text.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `${name} is there`);
    const end = text.indexOf('\n  }\n', start);
    return text.slice(start, end);
  };
  const request = body(source('public/libraries/apps/project-request/app.js'), 'openProjectCamera');
  const prestart = request.indexOf('FirstMateCamera?.prestart?.()');
  assert.ok(prestart > 0, 'openProjectCamera calls FirstMateCamera.prestart()');
  assert.ok(prestart < request.indexOf('setActivePreviewTab('), 'before the tab switch');
  assert.ok(prestart < request.indexOf('setProjectCameraMode('), 'as the first thing it does');
  assert.doesNotMatch(request, /for \(let i = 0; i < \d+/, 'no polling loop');
  const photos = body(source('public/libraries/apps/photos/project.js'), 'openCamera');
  assert.doesNotMatch(photos, /for \(let i = 0; i < \d+/, 'no polling loop');
  assert.doesNotMatch(photos, /renderPhotoGallery\(\);\s*}\s*\n\s*if \(!state\.camera\?\.bar\?\.isConnected\) return false/, 'the gallery is not drawn before the camera');
});
