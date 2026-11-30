// An agent at work in a minimized window (GP-382): its bar shows typing dots beside the name while the agent works, and a
// new-message dot when the reply came while it was minimized, until the window is restored. An agent in a frame inside the
// window (a project window's tabs) marks the window around the frame.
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
const CHILD = '<!doctype html><html><head><script src="/window-manager.js"></script></head><body><div id="agent"></div></body></html>';

async function open(t) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/window-manager.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(SCRIPT); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url.startsWith('/child') ? CHILD : PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.evaluate(() => {
    window.makeWindow = (name, options = {}) => {
      const host = document.querySelector('main');
      const element = document.createElement('section'), header = document.createElement('header'), title = document.createElement('span');
      title.className = 'fm-window-minimized-identity'; title.innerHTML = `<i></i><strong>${name}</strong>`;
      const agent = document.createElement('div');
      header.append(title); element.append(header, agent); host.append(element);
      const win = FirstMateWindows.attach({ element, header, title, host, contentTarget: document.getElementById('mainPanels'), name, label: name, titleMenu: false, width: 600, height: 400, ...options });
      return { element, title, agent, win };
    };
    window.marker = (element) => {
      const node = element.querySelector('.fm-window-activity');
      return node ? { value: node.dataset.activity, dots: node.children.length, label: node.getAttribute('aria-label'), shown: getComputedStyle(node).display !== 'none', ...(node.dataset.activity === 'new' ? { filled: getComputedStyle(node).backgroundColor } : {}) } : null;
    };
  });
  return page;
}

test('typing dots while the agent works, a new-message dot for a reply that came while minimized, cleared on restore', async (t) => {
  const page = await open(t);
  const steps = await page.evaluate(() => {
    const one = makeWindow('Proposal', { mode: 'floating' });
    const out = {};
    FirstMateWindows.activity(one.agent, 'working');
    out.workingOpen = marker(one.element);
    one.win.setMode('minimized');
    out.workingMinimized = marker(one.element);
    out.beside = one.title.lastElementChild?.classList.contains('fm-window-activity');
    FirstMateWindows.activity(one.agent, 'done');
    out.replied = marker(one.element);
    one.win.restore();
    out.restored = marker(one.element);
    // A reply that came while the window was open is already seen.
    FirstMateWindows.activity(one.agent, 'working');
    FirstMateWindows.activity(one.agent, 'done');
    one.win.setMode('minimized');
    out.seen = marker(one.element);
    return out;
  });
  assert.deepEqual(steps.workingOpen, { value: 'working', dots: 3, label: 'Agent working', shown: false });
  assert.deepEqual(steps.workingMinimized, { value: 'working', dots: 3, label: 'Agent working', shown: true });
  assert.equal(steps.beside, true);
  // The new-message bubble is filled with the primary colour, not the working grey.
  assert.deepEqual(steps.replied, { value: 'new', dots: 1, label: 'New message', shown: true, filled: 'rgb(217, 48, 37)' });
  assert.equal(steps.restored, null);
  assert.equal(steps.seen, null);
});

test('one agent still working keeps the dots when another one finishes', async (t) => {
  const page = await open(t);
  const value = await page.evaluate(() => {
    const one = makeWindow('Project', { mode: 'minimized' });
    const second = document.createElement('div'); one.element.append(second);
    FirstMateWindows.activity(one.agent, 'working');
    FirstMateWindows.activity(second, 'working');
    FirstMateWindows.activity(one.agent, 'done');
    const during = marker(one.element)?.value;
    FirstMateWindows.activity(second, null);
    return { during, after: marker(one.element)?.value };
  });
  assert.deepEqual(value, { during: 'working', after: 'new' });
});

test('an agent in a frame inside the window marks the window around it', async (t) => {
  const page = await open(t);
  await page.evaluate(async () => {
    const one = makeWindow('Project', { mode: 'minimized' });
    const frame = document.createElement('iframe'); frame.src = '/child'; one.element.append(frame);
    window.frameWindow = one;
    await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
    const child = frame.contentWindow;
    child.FirstMateWindows.activity(child.document.getElementById('agent'), 'working');
  });
  assert.equal(await page.evaluate(() => marker(frameWindow.element)?.value), 'working');
  await page.evaluate(() => { const child = frameWindow.element.querySelector('iframe').contentWindow; child.FirstMateWindows.activity(child.document.getElementById('agent'), 'done'); });
  assert.equal(await page.evaluate(() => marker(frameWindow.element)?.value), 'new');
});
