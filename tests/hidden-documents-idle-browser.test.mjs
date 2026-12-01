// Hidden documents do no work (GP-441). Every project window, and the spare one booted ahead of the next open, is a
// whole portal document on the page's one main thread. PlatformAttention (platform-api.js) says whether anyone sees a
// document; pollers use PlatformAttention.every, which waits while it is not seen and catches up once when it is.
// Here a portal page with project-windows.js opens project windows whose documents each run a 1 s poller.
// Runs platform-api.js, window-manager.js and project-windows.js in headless Chrome (CHROME_PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url));
const SCRIPTS = { '/platform-api.js': read('platform-api/platform-api.js'), '/window-manager.js': read('window-manager/window-manager.js'), '/project-windows.js': read('window-manager/project-windows.js') };

// The portal: Portal.cfg names the organization, PlatformCommerce says boot is done (that is when a spare may start).
const PORTAL = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script>window.Portal={cfg:{userOrgId:'org_test'}};window.PlatformCommerce={onReady(callback){setTimeout(callback,0);}};</script>
<script src="/platform-api.js"></script><script src="/window-manager.js"></script><script src="/project-windows.js"></script>
<script>window.ticks=0;PlatformAttention.every(1000,()=>{window.ticks++;});</script></head>
<body style="margin:0"><main class="main" style="position:fixed;inset:0"><div id="mainPanels"></div></main></body></html>`;
// A project window's document: reports ready, and shows itself when asked to open a project, as the portal's does.
const WINDOW = `<!doctype html><html><head><meta charset="utf-8"><script src="/platform-api.js"></script></head><body>
<header><span class="title">Project</span><div class="controls"></div></header>
<script>
  window.ticks=0;PlatformAttention.every(1000,()=>{window.ticks++;});
  const token=new URLSearchParams(location.search).get('projectWindow'),host=parent.FirstMateProjectWindows;
  let shell=null;
  const show=async()=>{shell=window.shell=shell||host.attach(token,window,{header:document.querySelector('header'),title:document.querySelector('.title'),controlsHost:document.querySelector('.controls'),customChrome:true,presentationModes:true,mobileFullscreen:true,viewportCoordinates:true,name:'project',label:'Project',mode:'modal',width:900,height:600});shell.setVisible(true);return {};};
  host.ready(token,window,{openProject:show,open:show,close:()=>true});
</script></body></html>`;

async function open(t, viewport) {
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (SCRIPTS[path]) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(SCRIPTS[path]); return; }
    if (path !== '/') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url.includes('projectWindow=') ? WINDOW : PORTAL);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  await page.goto(`http://localhost:${server.address().port}/`);
  return page;
}
const spareWindow = (page) => page.waitForFunction(() => { const frame = document.querySelector('.fm-project-spare iframe'); return frame?.contentWindow?.PlatformAttention && frame.contentWindow.ticks !== undefined; }, null, { timeout: 20000 });
// Each document's poll count and whether it is seen.
const STATE = () => ({
  portal: { ticks: window.ticks, seen: PlatformAttention.seen },
  spare: (() => { const frame = document.querySelector('.fm-project-spare iframe'); return frame ? { ticks: frame.contentWindow.ticks, seen: frame.contentWindow.PlatformAttention.seen } : null; })(),
  windows: FirstMateProjectWindows.list().map((item) => ({ mode: item.mode, ticks: item.frame.contentWindow.ticks, seen: item.frame.contentWindow.PlatformAttention?.seen }))
});

test('on a phone the spare frame and the portal under a project window run no polls', async (t) => {
  const page = await open(t, { width: 390, height: 844 });
  await spareWindow(page);
  // The spare is booted and nobody sees it: its poller never runs.
  await page.waitForTimeout(3500);
  let state = await page.evaluate(STATE);
  assert.equal(state.spare.seen, false);
  assert.equal(state.spare.ticks, 0, 'the spare polled');
  assert.ok(state.portal.ticks >= 2, 'the portal polls while it is seen');

  // Opening a project takes the spare; on a phone its window covers the portal.
  await page.evaluate(() => FirstMateProjectWindows.open({ id: 'project_one', title: 'One' }));
  await page.waitForFunction(() => FirstMateProjectWindows.list()[0]?.frame.contentWindow.PlatformAttention?.seen === true, null, { timeout: 10000 });
  const covered = await page.evaluate(() => window.ticks);
  await page.waitForTimeout(3500);
  state = await page.evaluate(STATE);
  assert.equal(state.windows[0].mode, 'fullscreen');
  assert.equal(state.portal.seen, false);
  assert.equal(state.portal.ticks, covered, 'the portal polled under a full-screen window');
  assert.ok(state.windows[0].ticks >= 2, 'the shown window polls');

  // Closed: the portal is in view again and catches up at once (it missed ticks).
  await page.evaluate(() => FirstMateProjectWindows.close());
  await page.waitForFunction((before) => PlatformAttention.seen && window.ticks > before, covered, { timeout: 2500 });
});

test('on a desktop a minimized window and one behind a modal window wait; the one in front polls', async (t) => {
  const page = await open(t, { width: 1400, height: 900 });
  await spareWindow(page);
  await page.evaluate(() => FirstMateProjectWindows.open({ id: 'project_one', title: 'One' }));
  await page.waitForFunction(() => FirstMateProjectWindows.list()[0]?.frame.contentWindow.PlatformAttention?.seen === true, null, { timeout: 10000 });
  // A floating window leaves the portal in view.
  await page.evaluate(() => FirstMateProjectWindows.list()[0].frame.contentWindow.shell.setMode('floating'));
  await page.waitForFunction(() => FirstMateProjectWindows.list()[0].mode === 'floating' && PlatformAttention.seen, null, { timeout: 5000 });
  // A second, modal window covers the first and the portal.
  await page.evaluate(() => FirstMateProjectWindows.open({ id: 'project_two', title: 'Two' }));
  await page.waitForFunction(() => FirstMateProjectWindows.list().length === 2 && FirstMateProjectWindows.list()[1].frame.contentWindow.PlatformAttention?.seen === true, null, { timeout: 20000 });
  let before = await page.evaluate(STATE);
  await page.waitForTimeout(3500);
  let after = await page.evaluate(STATE);
  assert.equal(after.windows[0].seen, false);
  assert.equal(after.windows[0].ticks, before.windows[0].ticks, 'the covered window polled');
  assert.equal(after.portal.seen, false);
  assert.equal(after.portal.ticks, before.portal.ticks, 'the covered portal polled');
  assert.ok(after.windows[1].ticks > before.windows[1].ticks, 'the window in front polls');

  // Minimizing the front one puts the first and the portal back in view; the minimized one waits.
  await page.evaluate(() => FirstMateProjectWindows.list()[1].minimize());
  await page.waitForFunction(() => FirstMateProjectWindows.list()[0].frame.contentWindow.PlatformAttention.seen && PlatformAttention.seen, null, { timeout: 5000 });
  before = await page.evaluate(STATE);
  await page.waitForTimeout(3500);
  after = await page.evaluate(STATE);
  assert.equal(after.windows[1].mode, 'minimized');
  assert.equal(after.windows[1].seen, false);
  assert.equal(after.windows[1].ticks, before.windows[1].ticks, 'the minimized window polled');
  assert.ok(after.windows[0].ticks > before.windows[0].ticks && after.portal.ticks > before.portal.ticks);

  // Restored, it refreshes once soon after (it missed ticks).
  await page.evaluate(() => FirstMateProjectWindows.list()[1].restore());
  await page.waitForFunction((count) => FirstMateProjectWindows.list()[1].frame.contentWindow.ticks > count, after.windows[1].ticks, { timeout: 2500 });
});

test('every() waits while the tab is hidden and catches up once when it is shown', async (t) => {
  const page = await open(t, { width: 1400, height: 900 });
  const result = await page.evaluate(async () => {
    const runs = [];
    const poll = PlatformAttention.every(1000, () => runs.push(Date.now()));
    PlatformAttention.cover('test', true);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const whileCovered = runs.length;
    PlatformAttention.cover('test', false);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const caughtUp = runs.length;
    poll.stop();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return { whileCovered, caughtUp, stopped: runs.length };
  });
  assert.equal(result.whileCovered, 0);
  assert.ok(result.caughtUp >= 1 && result.caughtUp <= 3, `caught up ${result.caughtUp}`);
  assert.equal(result.stopped, result.caughtUp);
});
