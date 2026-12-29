// Which files the portal page leaves for later, and what it sends instead (docs/architecture/lazy-apps.md).
// libraries/app-runtime/lazy-files.json is the list; tools/lazy-apps/graph.mjs reads every file and says whether the
// list is safe; portal/lazy-files.php takes the listed tags out of the page. The loader itself is tested in
// tests/lazy-apps-loader-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { survey, problems, plan, closure, scan, manifestApps, pageScripts, publicRoot, LAZY_FILES } from '../tools/lazy-apps/graph.mjs';

const portalDir = fileURLToPath(new URL('../public/portal/', import.meta.url));
const v1Dir = fileURLToPath(new URL('../public/v1/', import.meta.url));
const hasPhp = !spawnSync('php', ['--version']).error;
const stored = JSON.parse(readFileSync(path.join(publicRoot, LAZY_FILES), 'utf8'));

test('the list is safe for this checkout: nothing at page start refers to something only a waiting file defines', () => {
  assert.deepEqual(problems(survey()), []);
});

test('every registered app declares its files, and each declared file exists', () => {
  const apps = manifestApps();
  assert.ok(apps.length > 50, `the manifest registers ${apps.length} apps`);
  const tagged = new Set(pageScripts().map((script) => script.file));
  for (const app of apps) {
    assert.ok(app.id, 'an app has an id');
    // An app with no file of its own is one a file the page loads at start registers; then that file must be there.
    assert.ok(app.files.length > 0, `${app.id} declares at least one file`);
    for (const file of app.files) assert.ok(existsSync(path.join(publicRoot, file)), `${app.id}: ${file} exists`);
  }
  // A waiting file is on nobody's page until an app asks: each one is reached from an app's declared files.
  const document = plan(survey()).document;
  // ... or from a file code asks for by what it provides (FirstMateEmbeddableApps.need), with the files that one requires.
  const reached = new Set(closure([...apps.flatMap((app) => app.files), ...Object.values(document.provides)], document));
  for (const file of stored.lazy) {
    assert.ok(tagged.has(file), `${file} keeps its tag in index.php, which says where it runs`);
    assert.ok(reached.has(file), `${file} is loaded by some app`);
  }
});

test('the scan sees who defines a name and who mentions it, and the checks catch an unsafe list', () => {
  const found = scan({
    'a.js': 'window.FirstMateThing = { go(){} }; Portal.modals = Portal.modals || {}; Portal.thing = 1;',
    'b.js': '// FirstMateThing in a comment\nfunction later(){ return window.FirstMateThing.go(); }',
    'c.js': 'if (Portal?.thing) Portal.modals.open();'
  });
  assert.deepEqual([...found.defines.keys()].sort(), ['FirstMateThing', 'Portal.thing']);
  assert.deepEqual(found.mentions['b.js'], ['FirstMateThing']);
  assert.deepEqual(found.mentions['c.js'], ['Portal.thing']);
  assert.deepEqual(found.mentions['a.js'], []);

  // Taking a file the shell calls at start off the page is refused, with the file and the name.
  const surveyed = survey();
  const shellNeeds = 'libraries/window-manager/window-manager.js';
  assert.ok(pageScripts().some((script) => script.file === shellNeeds));
  const unsafe = problems({ ...surveyed, lazy: { ...surveyed.lazy, lazy: [...surveyed.lazy.lazy, shellNeeds] } });
  assert.ok(unsafe.some((line) => line.includes('loads at start and refers to') && line.includes(shellNeeds)), unsafe.slice(0, 3).join('\n'));
  // So is listing a file that is not there, or one nothing would ever load.
  const missing = problems({ ...surveyed, lazy: { ...surveyed.lazy, lazy: [...surveyed.lazy.lazy, 'libraries/nothing/here.js'] } });
  assert.ok(missing.some((line) => line.includes('there is no such file')));
});

test('the offline copy still has every file an app can ask for', () => {
  const run = spawnSync(process.execPath, ['--import', 'tsx', '-e', `
    import('./platform/offline/assets.ts').then(({ selectOfflineAssets }) => {
      const { kept } = selectOfflineAssets(${JSON.stringify(publicRoot)});
      process.stdout.write(JSON.stringify(kept.map((file) => file.url)));
    });`], { cwd: v1Dir, encoding: 'utf8', maxBuffer: 64e6 });
  assert.equal(run.status, 0, run.stderr);
  const kept = new Set(JSON.parse(run.stdout).map((url) => url.replace(/^\/+/, '')));
  assert.ok(kept.size > 500, `the offline set has ${kept.size} files`);
  const absent = [...new Set([...stored.lazy, ...stored.files])].filter((file) => !kept.has(file));
  assert.deepEqual(absent, [], 'files an app loads that a person offline would not have');
});

/** Runs PHP with lazy-files.php loaded (and FIRSTMATE_LAZY_APPS as given); `code` echoes JSON. */
function php(code, input = '', lazyApps = '') {
  const result = spawnSync('php', ['-r', `chdir(${JSON.stringify(portalDir)}); require 'project-document.php'; require 'lazy-files.php'; ${code}`], { input, encoding: 'utf8', maxBuffer: 64e6, env: { ...process.env, FIRSTMATE_LAZY_APPS: lazyApps } });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
const srcs = (html) => [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/g)].map((match) => match[1]);

test('the page is sent without the waiting files\' tags and says what was taken out', { skip: !hasPhp && 'PHP is not installed' }, () => {
  const [first, second] = stored.lazy;
  const html = `<!DOCTYPE html><html><head><title>t</title>
  <script src="../libraries/shared/kept.js?v=1"></script>
  <script src="../${second}?v=2222222222222222"></script>
  <script defer src="../${first}?v=marked"></script>
  <script src="../${first}?v=1111111111111111"></script>
  <script src="scripts/core.js?v=3"></script>
  <script src="https://cdn.example.test/${first}"></script>
</head><body></body></html>`;
  const sent = php(`echo json_encode(portalLazyFilesFilter(stream_get_contents(STDIN)));`, html);
  // The plain tags of the two waiting files are gone; a tag with another attribute and another site's file stay.
  assert.deepEqual(srcs(sent), ['../libraries/shared/kept.js?v=1', `../${first}?v=marked`, 'scripts/core.js?v=3', `https://cdn.example.test/${first}`]);
  const table = JSON.parse(sent.match(/<script id="fm-app-files">window\.__FM_APP_FILES=(.*?);<\/script>/)[1]);
  assert.ok(sent.indexOf('fm-app-files') < sent.indexOf('kept.js'), 'the table comes before every script');
  // Each waiting file with the exact address its tag had, in the order the page had them.
  assert.deepEqual(Object.entries(table.lazy), [[second, `../${second}?v=2222222222222222`], [first, `../${first}?v=1111111111111111`]]);
  assert.deepEqual(table.needs, stored.needs);
  assert.deepEqual(table.provides, stored.provides);
  // Every other file an app declares has its content version: 16 hex characters, never a hand-written one.
  const versioned = Object.keys(table.versions);
  assert.ok(versioned.length > 100, `${versioned.length} files have a version`);
  for (const [file, version] of Object.entries(table.versions)) assert.match(version, /^[0-9a-f]{16}$/, file);
  assert.ok(!versioned.includes(first) && !versioned.includes(second));
  assert.deepEqual(stored.files.filter((file) => !versioned.includes(file) && file !== first && file !== second), []);

  // Switched off, and for a page with nowhere to say what was taken out, the page is sent as it is.
  assert.equal(php(`echo json_encode(portalLazyFilesFilter(stream_get_contents(STDIN)));`, html, '0'), html);
  const headless = html.replace('<head>', '<head lang="en">');
  assert.equal(php(`echo json_encode(portalLazyFilesFilter(stream_get_contents(STDIN)));`, headless), headless);
});

test('index.php sends every document through the filter, and a project document through both', { skip: !hasPhp && 'PHP is not installed' }, () => {
  const index = readFileSync(new URL('../public/portal/index.php', import.meta.url), 'utf8');
  assert.match(index, /require_once __DIR__ \. '\/lazy-files\.php';\s*ob_start\('portalDocumentFilter'\);/);
  const [first] = stored.lazy;
  const html = `<!DOCTYPE html><html><head><title>t</title>\n<script src="../${first}?v=1"></script>\n<script src="scripts/core.js?v=3"></script>\n</head><body></body></html>`;
  const both = (get) => php(`$_GET = ${get}; echo json_encode(portalDocumentFilter(stream_get_contents(STDIN)));`, html);
  for (const sent of [both('[]'), both(`['projectWindow' => 'x']`)]) {
    assert.deepEqual(srcs(sent), ['scripts/core.js?v=3']);
    assert.match(sent, /window\.__FM_APP_FILES=/);
  }
  // The real page: every waiting file has exactly one plain tag for the filter to take.
  for (const file of stored.lazy) {
    const tags = pageScripts(index).filter((script) => script.file === file);
    assert.equal(tags.length, 1, `${file} has one tag`);
    assert.match(tags[0].tag, /^<script src="[^"]+">$/, `${file}: a plain tag`);
  }
});
