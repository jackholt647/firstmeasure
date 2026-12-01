// A script file runs once per document (GP-449). index.php versions its scripts by content hash and the apps manifest
// by a release tag, so the same file reaches a page under two `?v=` values; loaders that compared full URLs ran every
// library the page already had a second time when an app's bundle loaded (booking.js when CRM opened, app-slots.js,
// conditions.js and nine more on the portal; gifs.js in every project window). These run the real loaders in headless
// Chrome (CHROME_PATH) and count executions by path: the embeddable-apps runtime's bundles, the widget runtime's
// dependencies and the assistant's navigator.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const library = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');

/** A script that counts its own runs by path (window.runs[path]) and may register an embeddable app. */
const counting = (path, extra = '') => `(window.runs ||= {})[${JSON.stringify(path)}] = (window.runs[${JSON.stringify(path)}] || 0) + 1;${extra}`;
const FILES = {
  '/libraries/app-runtime/firstmate-embeddable-apps.js': library('app-runtime/firstmate-embeddable-apps.js'),
  '/libraries/shared/lib.js': counting('lib'),
  '/libraries/shared/late.js': counting('late'),
  '/libraries/shared/config.js': counting('config'),
  '/libraries/apps/one/app.js': counting('one', `FirstMateEmbeddableApps.registerApp({ id: 'test.one', mount(ctx){ ctx.root.textContent = 'one'; } });`),
  '/libraries/apps/two/app.js': counting('two', `FirstMateEmbeddableApps.registerApp({ id: 'test.two', mount(ctx){ ctx.root.textContent = 'two'; } });`),
  '/libraries/platform-widgets/runtime.js': library('platform-widgets/runtime.js'),
  '/libraries/platform-widgets/types.js': `window.FirstMateWidgetTypes = { create: () => ({ validateDefinitions(){} }) };`,
  '/libraries/platform-widgets/types.json': '[]',
  '/libraries/platform-widgets/catalog.json': '[]',
  '/libraries/platform-widgets/gifs.js': counting('gifs'),
  '/libraries/platform-widgets/grouped-widgets.js': counting('grouped'),
  '/libraries/platform-widgets/extended-widgets.js': counting('extended'),
  '/libraries/platform-assistant/platform-assistant.js': library('platform-assistant/platform-assistant.js'),
  '/libraries/navigation/platform-navigator.js': counting('navigator', 'window.PlatformNavigator = { playRenders: async () => [] };')
};

const PAGES = {
  // The portal: libraries the page lists itself (content-hash versions), one deferred; the manifest names the same
  // files under its own versions. An app opened while the page still parses waits for the deferred one.
  '/portal/': `<!doctype html><html><head><meta charset="utf-8">
    <script src="/libraries/shared/lib.js?v=0123456789abcdef"></script>
    <script src="/libraries/app-runtime/firstmate-embeddable-apps.js?v=hash"></script>
    <script>
      const apps = window.FirstMateEmbeddableApps;
      apps.registerManifest({ id: 'test.one', name: 'One', bundles: ['/libraries/shared/lib.js?v=20261201-release', '/libraries/shared/late.js?v=20261201-release', '/libraries/apps/one/app.js?v=1'] });
      apps.registerManifest({ id: 'test.two', name: 'Two', bundles: ['/libraries/shared/lib.js?v=other', '/libraries/apps/one/app.js?v=2', '/libraries/apps/two/app.js?v=1', '/libraries/shared/config.js?mode=a&v=1', '/libraries/shared/config.js?mode=b&v=1'] });
      window.opened = (async () => {
        const one = document.createElement('div'), two = document.createElement('div'), again = document.createElement('div');
        document.documentElement.append(one, two, again);
        await Promise.all([apps.mount(one, 'test.one'), apps.mount(two, 'test.two'), apps.mount(again, 'test.one')]);
        return [one.textContent, two.textContent, again.textContent];
      })();
    </script>
    <script defer src="/libraries/shared/late.js?v=fedcba9876543210"></script>
    </head><body></body></html>`,
  // A project window: the page includes gifs.js itself; the widget runtime asks for it again under its own version.
  '/widgets/': `<!doctype html><html><head><meta charset="utf-8">
    <script src="/libraries/platform-widgets/gifs.js?v=0123456789abcdef"></script>
    <script src="/libraries/platform-widgets/runtime.js?v=hash"></script></head><body></body></html>`,
  // The assistant runs before the page's deferred navigator: it waits for that one rather than add another.
  '/assistant/': `<!doctype html><html><head><meta charset="utf-8">
    <script src="/libraries/platform-assistant/platform-assistant.js?v=hash"></script>
    <script defer src="/libraries/navigation/platform-navigator.js?v=0123456789abcdef"></script>
    </head><body></body></html>`
};

async function serve() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const body = PAGES[url.pathname] ?? FILES[url.pathname];
    if (body == null) { response.writeHead(404); response.end(); return; }
    const type = url.pathname.endsWith('/') ? 'text/html' : url.pathname.endsWith('.json') ? 'application/json' : 'application/javascript';
    // Deferred files are slow, so anything that runs before them could start a second copy.
    const delay = /late\.js|platform-navigator\.js/.test(url.pathname) ? 300 : 0;
    setTimeout(() => { response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); response.end(body); }, delay);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

/** Every script file the page parsed, by path, from the browser's own record (CDP Debugger.scriptParsed). */
async function parsedPaths(page) {
  const cdp = await page.context().newCDPSession(page);
  const paths = [];
  cdp.on('Debugger.scriptParsed', (event) => { if (/^http:/.test(event.url) && !event.url.endsWith('/')) paths.push(new URL(event.url).pathname + (new URL(event.url).searchParams.get('mode') ? `?mode=${new URL(event.url).searchParams.get('mode')}` : '')); });
  await cdp.send('Debugger.enable');
  return paths;
}
const twice = (paths) => [...new Set(paths.filter((path, index) => paths.indexOf(path) !== index))];

test('a script the page already has runs once, whatever its ?v=: bundles, widget dependencies and the navigator', async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const paths = await parsedPaths(page);

    await page.goto(`${origin}/portal/`);
    assert.deepEqual(await page.evaluate(() => window.opened), ['one', 'two', 'one'], 'every app mounted');
    assert.deepEqual(await page.evaluate(() => window.runs), { lib: 1, late: 1, one: 1, two: 1, config: 2 }, 'each file ran once; another query parameter than v is another script');

    await page.goto(`${origin}/widgets/`);
    await page.waitForFunction(() => window.runs?.grouped && window.runs?.extended);
    await page.evaluate(() => window.FirstMateWidgets?.ready);
    assert.deepEqual(await page.evaluate(() => window.runs), { gifs: 1, grouped: 1, extended: 1 });

    await page.goto(`${origin}/assistant/`);
    await page.waitForFunction(() => window.PlatformNavigator);
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => window.runs), { navigator: 1 });

    assert.deepEqual(twice(paths.filter((path) => !path.includes('config.js'))), [], 'no file was parsed twice in one document');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
