// The loader for files the portal page leaves for later (docs/architecture/lazy-apps.md). The page hands the apps
// runtime window.__FM_APP_FILES (portal/lazy-files.php); these run the real runtime in headless Chrome (CHROME_PATH)
// against a small site and check: nothing waiting runs at page start; opening an app runs each file once, however
// many opens ask at the same moment; the waiting files an app leads to run first, in the page's order; a file an
// app declares is asked for at its content version; a file that fails to load says so, offers Retry and loads on the
// retry; need() loads the file that defines a global; fetching ahead downloads without running.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const library = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');

/** A script that notes that it ran (window.ran, in order) and may do something more. */
const noting = (name, extra = '') => `(window.ran ||= []).push(${JSON.stringify(name)});${extra}`;
const app = (id, text) => `FirstMateEmbeddableApps.registerApp({ id: ${JSON.stringify(id)}, mount(ctx){ ctx.root.textContent = ${JSON.stringify(text)}; } });`;
const FILES = {
  '/libraries/app-runtime/firstmate-embeddable-apps.js': library('app-runtime/firstmate-embeddable-apps.js'),
  '/libraries/window-manager/window-manager.js': library('window-manager/window-manager.js'),
  '/libraries/shared/base.js': noting('base', 'window.FirstMateBase = { name: "base" };'),
  '/libraries/shared/editor.js': noting('editor', 'window.FirstMateEditor = { base: window.FirstMateBase.name };'),
  '/libraries/shared/eager.js': noting('eager'),
  '/libraries/apps/one/app.js': noting('one', `window.oneSaw = window.FirstMateEditor.base; ${app('test.one', 'one')}`),
  '/libraries/apps/two/app.js': noting('two', app('test.two', 'two')),
  '/libraries/apps/broken/app.js': noting('broken', app('test.broken', 'mended'))
};

// What portal/lazy-files.php would hand the runtime: three files wait (base before editor, as the page ran them),
// one/app.js mentions the editor, which mentions base; eager.js and the apps' own files have content versions.
const APP_FILES = {
  lazy: {
    'libraries/shared/base.js': '../libraries/shared/base.js?v=aaaaaaaaaaaaaaaa',
    'libraries/shared/editor.js': '../libraries/shared/editor.js?v=bbbbbbbbbbbbbbbb',
    'libraries/apps/broken/app.js': '../libraries/apps/broken/app.js?v=dddddddddddddddd'
  },
  needs: { 'libraries/apps/one/app.js': ['libraries/shared/editor.js'], 'libraries/shared/editor.js': ['libraries/shared/base.js'] },
  provides: { FirstMateBase: 'libraries/shared/base.js' },
  versions: { 'libraries/apps/one/app.js': 'cccccccccccccccc', 'libraries/shared/eager.js': 'eeeeeeeeeeeeeeee' }
};

const page = (body = '') => `<!doctype html><html><head><meta charset="utf-8">
  <script>window.__FM_APP_FILES = ${JSON.stringify(APP_FILES)};</script>
  <script src="../libraries/shared/eager.js?v=eeeeeeeeeeeeeeee"></script>
  <script src="../libraries/window-manager/window-manager.js"></script>
  <script src="../libraries/app-runtime/firstmate-embeddable-apps.js"></script>
  <script>
    const apps = window.FirstMateEmbeddableApps;
    // The manifest lists the editor after the app's own file and under release versions, as the real one does.
    apps.registerManifest({ id: 'test.one', name: 'One', bundles: ['/libraries/shared/eager.js?v=20261201', '/libraries/apps/one/app.js?v=20261201', '/libraries/shared/editor.js?v=20261201'] });
    apps.registerManifest({ id: 'test.two', name: 'Two', bundles: ['/libraries/apps/two/app.js?v=7'] });
    apps.registerManifest({ id: 'test.broken', name: 'Broken', bundles: ['/libraries/apps/broken/app.js?v=1'] });
    ${body}
  </script></head><body><div id="a"></div><div id="b"></div><div id="c"></div></body></html>`;

async function serve() {
  const state = { asked: [], broken: true };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/portal/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end(page()); return; }
    state.asked.push(url.pathname + url.search);
    const body = FILES[url.pathname];
    if (body == null || (state.broken && url.pathname.includes('/broken/'))) { response.writeHead(404); response.end(); return; }
    // Slow enough that opens asked for together overlap.
    setTimeout(() => { response.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' }); response.end(body); }, 60);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, state, origin: `http://127.0.0.1:${server.address().port}` };
}

async function withPage(run) {
  const { server, state, origin } = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const tab = await browser.newPage();
    const errors = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`${origin}/portal/`);
    await run(tab, state, errors);
  } finally {
    await browser.close();
    server.close();
  }
}
const asked = (state, name) => state.asked.filter((url) => url.includes(name));

test('a waiting file does not run at page start; opening an app runs what it leads to once, in the page\'s order', async () => {
  await withPage(async (tab, state, errors) => {
    assert.deepEqual(await tab.evaluate(() => window.ran), ['eager'], 'only the page\'s own file ran');
    assert.deepEqual(await tab.evaluate(() => window.FirstMateEmbeddableApps.waitingFiles()), Object.keys(APP_FILES.lazy));
    assert.equal(await tab.evaluate(() => typeof window.FirstMateBase), 'undefined');

    // Three opens of the same app at once (two places and a hover that prepares it) and another app beside them.
    const shown = await tab.evaluate(async () => {
      const apps = window.FirstMateEmbeddableApps;
      const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id));
      await Promise.all([apps.mount(a, 'test.one'), apps.prepare('test.one'), apps.mount(b, 'test.one'), apps.mount(c, 'test.two')]);
      return [a.textContent, b.textContent, c.textContent];
    });
    assert.deepEqual(shown, ['one', 'one', 'two']);
    const ran = await tab.evaluate(() => window.ran);
    assert.deepEqual([...ran].sort(), ['base', 'editor', 'eager', 'one', 'two'].sort(), 'each file ran once');
    const order = ran.filter((name) => ['base', 'editor', 'one'].includes(name));
    assert.deepEqual(order, ['base', 'editor', 'one'], 'waiting files first, in the order the page ran them, then the app\'s own');
    assert.equal(await tab.evaluate(() => window.oneSaw), 'base', 'the app\'s file found what it refers to');

    // Each file was asked for once: a waiting file at its tag's address, a declared file at its content version, a
    // file with neither as the manifest writes it. The file the page already had was not asked for again.
    assert.deepEqual(asked(state, 'base.js'), ['/libraries/shared/base.js?v=aaaaaaaaaaaaaaaa']);
    assert.deepEqual(asked(state, 'editor.js'), ['/libraries/shared/editor.js?v=bbbbbbbbbbbbbbbb']);
    assert.deepEqual(asked(state, 'one/app.js'), ['/libraries/apps/one/app.js?v=cccccccccccccccc']);
    assert.deepEqual(asked(state, 'two/app.js'), ['/libraries/apps/two/app.js?v=7']);
    assert.deepEqual(asked(state, 'eager.js'), ['/libraries/shared/eager.js?v=eeeeeeeeeeeeeeee']);

    // Opening again loads nothing more.
    const before = state.asked.length;
    await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('a'), 'test.one'));
    assert.equal(state.asked.length, before);
    assert.deepEqual(errors, []);
  });
});

test('a file that fails to load says so with Retry, and the retry loads it', async () => {
  await withPage(async (tab, state) => {
    const failed = await tab.evaluate(() => window.FirstMateEmbeddableApps.mount(document.getElementById('a'), 'test.broken').then(() => false, () => true));
    assert.equal(failed, true, 'the open reports the failure to its caller');
    assert.match(await tab.evaluate(() => document.getElementById('a').textContent), /Could not load\. Please try again\./);
    assert.equal(await tab.evaluate(() => document.querySelectorAll('script[src*="/broken/"]').length), 0, 'the failed script is not left on the page');
    assert.equal(asked(state, '/broken/').length, 1);

    state.broken = false;
    await tab.click('#a .fm-opening-status button');
    await tab.waitForFunction(() => document.getElementById('a').textContent === 'mended');
    assert.equal(asked(state, '/broken/').length, 2);
    assert.deepEqual(await tab.evaluate(() => window.ran.filter((name) => name === 'broken')), ['broken'], 'it ran once');
  });
});

test('need() loads the file that defines a global, once; fetching ahead downloads without running', async () => {
  await withPage(async (tab, state, errors) => {
    const got = await tab.evaluate(async () => {
      const apps = window.FirstMateEmbeddableApps;
      const [one, two, none] = await Promise.all([apps.need('FirstMateBase'), apps.need('FirstMateBase'), apps.need('FirstMateNothing')]);
      return [one?.name, one === two, none === undefined, (await apps.need('FirstMateBase')) === one];
    });
    assert.deepEqual(got, ['base', true, true, true]);
    assert.deepEqual(asked(state, 'base.js'), ['/libraries/shared/base.js?v=aaaaaaaaaaaaaaaa']);

    const links = await tab.evaluate(() => {
      const apps = window.FirstMateEmbeddableApps;
      const added = apps.fetchAhead(['test.one', 'test.two']);
      const again = apps.fetchAhead(['test.one']);
      return { added, again, hrefs: [...document.querySelectorAll('link[rel="prefetch"]')].map((link) => new URL(link.href).pathname + new URL(link.href).search) };
    });
    // base.js is already there and eager.js is on the page; the rest is fetched at the address it will load from.
    assert.deepEqual(links, { added: 3, again: 0, hrefs: ['/libraries/shared/editor.js?v=bbbbbbbbbbbbbbbb', '/libraries/apps/one/app.js?v=cccccccccccccccc', '/libraries/apps/two/app.js?v=7'] });
    assert.deepEqual(await tab.evaluate(() => window.ran), ['eager', 'base'], 'nothing fetched ahead ran');
    assert.deepEqual(errors, []);
  });
});
