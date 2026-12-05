// What a project document loads (GP-442, docs/architecture/window-shell.md "What a project document loads").
// A project window or pane is index.php in a frame (?projectWindow= / ?projectPane=); portal/project-document.php
// leaves the portal's own apps out of it. These tests hold that to a budget, keep everything a project tab needs in
// it, and check in a real browser that the page still is the whole portal anywhere but an accepted frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const portalDir = fileURLToPath(new URL('../public/portal/', import.meta.url));
const hasPhp = !spawnSync('php', ['--version']).error;

// At most this many scripts index.php lists for a project document (158 of the portal's 238 on 2026-12-01). Raise it
// only for a script every project window needs; a script one tab needs belongs to that tab's app.
const PROJECT_DOCUMENT_SCRIPT_BUDGET = 165;

/** Runs PHP with project-document.php loaded; `code` echoes JSON. */
function php(code, input = '') {
  const result = spawnSync('php', ['-r', `chdir(${JSON.stringify(portalDir)}); require 'project-document.php'; require_once 'lazy-files.php'; require_once 'tiktok-pixel.php'; ${code}`], { input, encoding: 'utf8', maxBuffer: 64e6 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

/** index.php's markup with its PHP evaluated the simple way: asset versions as "v", every conditional block kept. */
function renderedPortal() {
  return php(`
    $html = file_get_contents('index.php');
    $html = preg_replace("/<\\\\?= *portalAssetVersion\\\\('[^']*'\\\\) *\\\\?>/", 'v', $html);
    $html = preg_replace('/<\\\\?= *fm_tiktok_pixel\\\\(\\\\) *\\\\?>/', fm_tiktok_pixel(), $html);
    $html = preg_replace('/<\\\\?(php|=).*?\\\\?>/s', '', substr($html, strpos($html, '<!DOCTYPE html>')));
    $_GET = ['projectWindow' => 'x'];
    echo json_encode(['portal' => $html, 'project' => portalProjectDocumentFilter($html), 'sent' => portalDocumentFilter($html)]);
  `);
}
const scriptSrcs = (html) => [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/g)].map((match) => match[1]);
const path = (src) => src.replace(/[?#].*$/, '').replace(/^(\.\.\/)+|^\//, '').replace(/^(?!https?:|libraries\/|portal\/)/, 'portal/');

/** Every bundle the apps manifest lists for an app shown in a project window, and those of its dependencies. */
function projectAppBundles() {
  const manifests = [];
  const window = { FirstMateEmbeddableApps: { registerManifest: (app) => manifests.push(app), registerApp() {} } };
  const context = { window, document: { currentScript: { src: 'https://example.test/libraries/apps/firstmate-apps-manifest.js' } }, URL, globalThis: {} };
  vm.runInNewContext(readFileSync(new URL('../public/libraries/apps/firstmate-apps-manifest.js', import.meta.url), 'utf8'), context);
  const byId = new Map(manifests.map((app) => [app.id, app]));
  const wanted = new Set(manifests.filter((app) => (app.surfaces || []).includes('project_modal')).map((app) => app.id));
  for (const id of [...wanted]) for (const dep of byId.get(id)?.dependencies || []) wanted.add(dep);
  return new Set([...wanted].flatMap((id) => byId.get(id)?.bundles || []).map((url) => new URL(url).pathname.slice(1)));
}

test('a project document stays within its script budget and keeps what project tabs need', { skip: !hasPhp && 'PHP is not installed' }, () => {
  const { portal, project, sent } = renderedPortal();
  const portalScripts = scriptSrcs(portal).map(path), projectScripts = scriptSrcs(project).map(path);
  assert.ok(portalScripts.length > 200, `the portal page still lists its scripts (${portalScripts.length})`);
  // What is sent is also without the files that wait for their app (portal/lazy-files.php); `project` below is this
  // filter alone, so the checks on what it keeps and leaves out stay about this filter.
  const sentScripts = scriptSrcs(sent).map(path);
  assert.ok(sentScripts.length <= PROJECT_DOCUMENT_SCRIPT_BUDGET, `a project document loads ${sentScripts.length} scripts; the budget is ${PROJECT_DOCUMENT_SCRIPT_BUDGET}`);
  assert.deepEqual(sentScripts.filter((src) => !projectScripts.includes(src)), [], 'waiting files only take scripts away');
  const left = portalScripts.filter((src) => !projectScripts.includes(src));
  assert.ok(left.length >= 60, `the portal's own apps are left out (${left.length})`);
  if (process.env.VERBOSE) console.log({ portal: portalScripts.length, project: projectScripts.length, left: left.length });

  // Nothing a project tab, its dependencies or the window itself needs is left out.
  const needed = [...projectAppBundles()].filter((bundle) => portalScripts.includes(bundle));
  assert.ok(needed.length > 30);
  assert.deepEqual(needed.filter((bundle) => left.includes(bundle)), [], 'scripts a project tab app lists in the apps manifest');
  for (const kept of ['libraries/apps/project-request/app.js', 'libraries/window-manager/window-manager.js', 'portal/scripts/core.js',
    'libraries/apps/materials/project.js', 'libraries/apps/docs/project.js', 'libraries/apps/documents/project.js', 'libraries/apps/checklists/app.js',
    'libraries/apps/crew/app.js', 'libraries/apps/sales/app.js', 'libraries/apps/firstmeasure/order/exteriors.js',
    'libraries/web-widgets/firstmate-web-widgets.js', 'libraries/portal-widgets/firstmate-portal-widgets.js',
    'libraries/tab-guides/tab-guides.js', 'libraries/guided-experiences/guided-experiences.js', 'libraries/navigation/platform-navigator.js',
    'libraries/platform-offline/platform-offline.js', 'libraries/app-host/app-host.js', 'libraries/apps/settings/sms-registration.js',
    'libraries/apps/contacts/modal.js']) {
    assert.ok(projectScripts.includes(kept), `${kept} loads in a project document`);
  }
  for (const out of ['libraries/apps/projects/viewer.js', 'libraries/apps/scheduling/app.js', 'libraries/apps/settings/company.js',
    'libraries/apps/people/people-kit.js', 'portal/scripts/topbar.js']) {
    assert.ok(left.includes(out), `${out} is left out of a project document`);
  }
  assert.ok(left.some((src) => src.startsWith('https://www.googletagmanager.com/')), 'no Google tag in a project document');
  assert.doesNotMatch(project.replace(/fmProjectDocumentScript\(.*?\)<\/script>/gs, ''), /ttq\.page\(\)/, 'no TikTok page view from a project window');

  // Each left-out script is written back in place, in order, when the page is not an accepted frame.
  const written = [...project.matchAll(/fmProjectDocumentScript\(("(?:[^"\\]|\\.)*"),/g)].map((match) => JSON.parse(match[1]));
  assert.equal(written.filter((tag) => /^<script\b[^>]*\bsrc=/.test(tag)).length, left.length);

  // Every entry of the list still names a script the page loads.
  const listed = php(`echo json_encode(PORTAL_PROJECT_DOCUMENT_SKIPS);`);
  for (const entry of listed) assert.ok(portalScripts.some((src) => entry.endsWith('/') ? src.startsWith(entry) : src === entry), `${entry} is a script index.php loads`);
});

test('the portal page itself is unchanged: only project windows and panes are filtered', { skip: !hasPhp && 'PHP is not installed' }, () => {
  const index = readFileSync(new URL('../public/portal/index.php', import.meta.url), 'utf8');
  // Every document goes through portal/lazy-files.php, which applies the project filter only to a project document.
  assert.match(index, /ob_start\('portalDocumentFilter'\);/);
  assert.match(readFileSync(new URL('../public/portal/lazy-files.php', import.meta.url), 'utf8'), /portalProjectDocument\(\)\) \? portalProjectDocumentFilter\(\$html\) : \$html;/);
  assert.deepEqual(php(`$_GET = []; echo json_encode([portalProjectDocument()]);`), [false]);
  assert.deepEqual(php(`$_GET = ['projectWindow' => 'x']; echo json_encode([portalProjectDocument()]);`), [true]);
  assert.deepEqual(php(`$_GET = ['projectPane' => 'x']; echo json_encode([portalProjectDocument()]);`), [true]);
  // The service worker never keeps a project document as the person's shell.
  assert.match(readFileSync(new URL('../public/portal/sw.js', import.meta.url), 'utf8'), /RENDER_PARAMS = \[[^\]]*'projectWindow', 'projectPane'\]/);
});

test('in a browser: an accepted frame skips the portal-only scripts; anywhere else they run in order', { skip: !hasPhp && 'PHP is not installed' }, async () => {
  // A stand-in page: a kept script, a portal-only one that injects its CSS, another kept one.
  const page = php(`echo json_encode(portalProjectDocumentFilter(stream_get_contents(STDIN)));`, `<!DOCTYPE html><html><head><title>t</title></head><body>
<script src="/libraries/kept-a.js?v=1"></script>
<script src="../libraries/apps/people/people-kit.js?v=2"></script>
<script src="/libraries/kept-c.js?v=3"></script>
</body></html>`);
  const scripts = {
    '/libraries/kept-a.js': "(window.order ||= []).push('a');",
    '/libraries/apps/people/people-kit.js': "(window.order ||= []).push('people'); document.head.append(Object.assign(document.createElement('style'), {id: 'css_people', textContent: 'body{}'}));",
    '/libraries/kept-c.js': "(window.order ||= []).push('c');"
  };
  const parent = (accepted) => `<!DOCTYPE html><script>window.FirstMateProjectWindows = { accepts: (token, child) => ${accepted} && token === 'tok' && child === document.querySelector('iframe').contentWindow };</script>
<iframe name="fm-project-window:tok" src="/portal/?projectWindow=tok"></iframe>`;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/portal/') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
    if (url.pathname === '/host-accepts') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(parent(true));
    if (url.pathname === '/host-refuses') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(parent(false));
    if (scripts[url.pathname]) return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(scripts[url.pathname]);
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const tab = await browser.newPage();
    const state = (frame) => frame.evaluate(() => ({ order: window.order, css: !!document.getElementById('css_people'), frame: window.FirstMateProjectDocument.frame, skipped: window.FirstMateProjectDocument.skipped.length }));
    const child = async () => { await tab.waitForFunction(() => document.querySelector('iframe')?.contentWindow?.order?.includes('c')); return tab.frames().find((frame) => frame !== tab.mainFrame()); };

    await tab.goto(origin + '/portal/?projectWindow=tok');
    assert.deepEqual(await state(tab.mainFrame()), { order: ['a', 'people', 'c'], css: true, frame: false, skipped: 0 }, 'opened by hand: the whole portal, in order');

    await tab.goto(origin + '/host-refuses');
    assert.deepEqual(await state(await child()), { order: ['a', 'people', 'c'], css: true, frame: false, skipped: 0 }, 'a token the portal does not know: the whole portal');

    await tab.goto(origin + '/host-accepts');
    const frame = await child();
    assert.deepEqual(await state(frame), { order: ['a', 'c'], css: false, frame: true, skipped: 1 }, 'a project window: no portal-only script, no portal-only CSS');
    await frame.evaluate(() => Promise.all([window.FirstMateProjectDocument.load('apps/people/people-kit.js'), window.FirstMateProjectDocument.load('apps/people/people-kit.js')]));
    assert.deepEqual((await state(frame)).order, ['a', 'c', 'people'], 'a left-out script loads on demand, once');
    assert.deepEqual(await frame.evaluate(() => window.FirstMateProjectDocument.load('not-left-out.js')), [false]);
  } finally {
    await browser.close();
    server.close();
  }
});
