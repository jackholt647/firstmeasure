// A desktop window narrower than its narrowWidth is marked data-window-narrow (GP-525): the project window lays itself out
// like the phone (trays in a footer bar, tabs that name themselves) but keeps its desktop window controls. A phone is never
// narrow, a minimized window keeps what it was, and a window without narrowWidth is never marked.
// Runs public/libraries/window-manager/window-manager.js in headless Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SCRIPT = readFileSync(new URL('../public/libraries/window-manager/window-manager.js', import.meta.url));
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script src="/window-manager.js"></script></head>
<body style="margin:0"><main class="main" style="position:fixed;inset:0"><div id="mainPanels"></div></main></body></html>`;

async function open(t, viewport) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/window-manager.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(SCRIPT); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.evaluate(() => {
    const host = document.querySelector('main');
    window.make = (name, options) => {
      const element = document.createElement('section'), header = document.createElement('header'), title = document.createElement('span');
      title.textContent = name; header.append(title); element.append(header); host.append(element);
      const win = FirstMateWindows.attach({ element, header, title, host, contentTarget: document.getElementById('mainPanels'), name, label: name, width: 1200, height: 800, dockWidth: 900, minWidth: 360, ...options });
      return { element, header, win };
    };
    window.flags = ({ element, header }) => ({ element: element.dataset.windowNarrow, header: header.dataset.windowNarrow, mobile: header.dataset.windowMobile, controls: [...element.querySelectorAll('.fm-window-controls button')].filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.dataset.windowAction) });
    window.frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  return page;
}

test('a desktop window narrower than narrowWidth is narrow, keeps its controls, and is wide again when widened', async (t) => {
  const page = await open(t, { width: 1600, height: 1000 });
  const result = await page.evaluate(async () => {
    const project = make('project', { mode: 'docked', narrowWidth: 760, presentationModes: true, allowFullscreen: false });
    const other = make('other', { mode: 'docked', dockWidth: 500 });
    const out = {};
    await frame(); out.wide = flags(project); out.other = flags(other);
    project.win.applyPlacement({ mode: 'docked', dockSide: 'right', dockWidth: 540 });
    await frame(); out.narrow = flags(project);
    project.win.setMode('minimized');
    await frame(); out.minimized = flags(project);
    project.win.restore();
    await frame(); out.restored = flags(project);
    project.win.applyPlacement({ mode: 'docked', dockSide: 'right', dockWidth: 1000 });
    await frame(); out.widened = flags(project);
    return out;
  });
  assert.equal(result.wide.header, 'false');
  assert.equal(result.other.header, undefined, 'a window without narrowWidth is never marked');
  assert.equal(result.narrow.header, 'true');
  assert.equal(result.narrow.element, 'true');
  assert.equal(result.narrow.mobile, 'false', 'narrow is not the phone');
  assert.deepEqual(result.narrow.controls, result.wide.controls, 'a narrow window keeps every window control');
  assert.ok(result.narrow.controls.length > 1);
  assert.equal(result.minimized.header, 'true', 'minimized, it keeps what it was');
  assert.equal(result.restored.header, 'true');
  assert.equal(result.widened.header, 'false');
});

test('a phone is never narrow', async (t) => {
  const page = await open(t, { width: 390, height: 844 });
  const result = await page.evaluate(async () => { const project = make('project', { mode: 'modal', narrowWidth: 760 }); await frame(); return flags(project); });
  assert.equal(result.mobile, 'true');
  assert.equal(result.header, 'false');
});
