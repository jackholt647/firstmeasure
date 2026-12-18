// GP-675: an app that brings its stylesheet as a <link> (Doc Studio's documents.css, the CRM's crm.css) draws at once,
// and until the file arrives the page showed its raw HTML. The apps runtime now keeps the app's root covered by a
// spinner while any of the site's stylesheets added before or during the mount is still on its way, and uncovers it
// once each has loaded or failed. These run the real runtime in headless Chrome (CHROME_PATH) against a small site
// whose stylesheets answer only when the test says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const RUNTIME = readFileSync(new URL('../public/libraries/app-runtime/firstmate-embeddable-apps.js', import.meta.url), 'utf8');

const page = `<!doctype html><html><head><meta charset="utf-8">
  <script src="/libraries/app-runtime/firstmate-embeddable-apps.js"></script>
  <script>
    const apps = window.FirstMateEmbeddableApps;
    const link = (href) => { const node = document.createElement('link'); node.rel = 'stylesheet'; node.href = href; document.head.appendChild(node); };
    // Draws first and adds its stylesheet in the same step, as Doc Studio does.
    apps.registerApp({ id: 'test.slow', mount(ctx){ link('/css/slow.css'); ctx.root.innerHTML = '<p class="styled">Slow</p>'; } });
    apps.registerApp({ id: 'test.broken', mount(ctx){ link('/css/missing.css'); ctx.root.innerHTML = '<p class="styled">Broken</p>'; } });
    // Adds its stylesheet, waits for data, then replaces the root.
    apps.registerApp({ id: 'test.async', async mount(ctx){ link('/css/async.css'); await new Promise((r) => setTimeout(r, 30)); ctx.root.innerHTML = '<p class="styled">Async</p>'; } });
    apps.registerApp({ id: 'test.plain', mount(ctx){ ctx.root.innerHTML = '<p>Plain</p>'; } });
  </script></head><body><div id="a"></div><div id="b"></div><div id="c"></div><div id="d"></div></body></html>`;

async function serve() {
  const held = new Map();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/portal/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end(page); return; }
    if (url.pathname === '/libraries/app-runtime/firstmate-embeddable-apps.js') {
      response.writeHead(200, { 'content-type': 'application/javascript' }); response.end(RUNTIME); return;
    }
    if (url.pathname === '/css/missing.css') { setTimeout(() => { response.writeHead(404); response.end(); }, 150); return; }
    if (url.pathname.startsWith('/css/')) {
      // Answered when the test releases it.
      held.set(url.pathname, () => { response.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' }); response.end('.styled{color:rgb(1, 2, 3)}'); });
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const release = async (path) => {
    for (let i = 0; i < 100 && !held.has(path); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(held.has(path), `${path} was asked for`);
    held.get(path)();
  };
  return { server, release, origin: `http://127.0.0.1:${server.address().port}` };
}

async function withPage(run) {
  const { server, release, origin } = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const tab = await browser.newPage();
    const errors = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`${origin}/portal/`);
    await run(tab, release);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}

const look = (tab, id) => tab.evaluate((id) => {
  const root = document.getElementById(id);
  const content = root.querySelector('p');
  return {
    covered: root.hasAttribute('data-fm-styles-pending'),
    busy: root.getAttribute('aria-busy'),
    spinner: !!root.querySelector(':scope > .fm-styles-wait'),
    contentOpacity: content ? getComputedStyle(content).opacity : null,
    color: content ? getComputedStyle(content).color : null,
    position: root.style.position
  };
}, id);
const uncovered = (tab, id) => tab.waitForFunction((id) => !document.getElementById(id).hasAttribute('data-fm-styles-pending'), id, { timeout: 5000 });

test('an app stays covered until the stylesheet it added has loaded, then shows styled', async () => {
  await withPage(async (tab, release) => {
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('a'), 'test.slow'));
    const before = await look(tab, 'a');
    assert.equal(before.covered, true);
    assert.equal(before.spinner, true);
    assert.equal(before.busy, 'true');
    assert.equal(before.contentOpacity, '0', 'the raw HTML is not seen');
    assert.equal(before.position, 'relative', 'a static root holds the spinner');
    await release('/css/slow.css');
    await uncovered(tab, 'a');
    const after = await look(tab, 'a');
    assert.deepEqual(after, { covered: false, busy: null, spinner: false, contentOpacity: '1', color: 'rgb(1, 2, 3)', position: '' });
  });
});

test('a stylesheet that fails uncovers the app; an app with none is never covered', async () => {
  await withPage(async (tab) => {
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('b'), 'test.plain'));
    assert.equal((await look(tab, 'b')).covered, false);
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('c'), 'test.broken'));
    assert.equal((await look(tab, 'c')).covered, true);
    await uncovered(tab, 'c');
    const after = await look(tab, 'c');
    assert.equal(after.contentOpacity, '1');
    assert.equal(after.spinner, false);
  });
});

test('an app that redraws its root after waiting keeps the spinner, and a new mount replaces the cover', async () => {
  await withPage(async (tab, release) => {
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('d'), 'test.async'));
    const before = await look(tab, 'd');
    assert.equal(before.covered, true);
    assert.equal(before.spinner, true, 'the spinner is put back after the app replaced the root');
    assert.equal(before.contentOpacity, '0');
    // Another app mounted on the same root takes it over: the old cover goes with the old app.
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('d'), 'test.plain'));
    const replaced = await look(tab, 'd');
    // async.css is still on its way, so the new app waits for it too.
    assert.equal(replaced.covered, true);
    assert.equal(await tab.evaluate(() => document.querySelectorAll('#d > .fm-styles-wait').length), 1);
    await release('/css/async.css');
    await uncovered(tab, 'd');
    assert.equal((await look(tab, 'd')).contentOpacity, '1');
  });
});

test('stylesheet() adds a file once and resolves when it has loaded', async () => {
  await withPage(async (tab, release) => {
    await tab.evaluate(() => {
      window.done = [];
      const apps = window.FirstMateEmbeddableApps;
      apps.stylesheet('/css/helper.css?v=1', { id: 'helper-css' }).then((loaded) => window.done.push(loaded));
      apps.stylesheet('/css/helper.css?v=1', { id: 'helper-css' }).then((loaded) => window.done.push(loaded));
    });
    assert.equal(await tab.evaluate(() => document.querySelectorAll('link[href*="helper.css"]').length), 1);
    assert.deepEqual(await tab.evaluate(() => window.done), []);
    await release('/css/helper.css');
    await tab.waitForFunction(() => window.done.length === 2);
    assert.deepEqual(await tab.evaluate(() => window.done), [true, true]);
    // Already loaded: resolves at once.
    assert.equal(await tab.evaluate(() => window.FirstMateEmbeddableApps.stylesheet('/css/helper.css?v=2')), true);
  });
});
