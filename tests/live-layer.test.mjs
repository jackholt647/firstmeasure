// The live layer (docs/architecture/live-layer.md): what the droplet's sync sends, and what the web host's
// receiver serves, refuses and retires, with a scratch repository standing in for the checkout and the release.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { desiredFiles, liveHash, reconcile } from '../tools/live-layer/live-sync.mjs';

const receiverScript = fileURLToPath(new URL('../tools/live-layer/fm-live-receive.py', import.meta.url));
const python = ['python3', 'python'].find((name) => spawnSync(name, ['--version'], { encoding: 'utf8' }).stdout?.startsWith('Python 3'));

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), 'live-layer-'));
  const repo = path.join(dir, 'repo');
  const write = (rel, text) => { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), text); };
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  mkdirSync(repo);
  git('init', '-q', '-b', 'canonical');
  git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T'); git('config', 'core.autocrlf', 'false');
  write('public/libraries/a/a.css', '.a{color:red}\n');
  write('public/libraries/b/b.js', 'export const b = 1;\n');
  write('public/portal/index.php', '<?php echo 1;\n');
  write('public/v1/server.ts', 'export {};\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const release = path.join(dir, 'release');
  cpSync(path.join(repo, 'public'), release, { recursive: true });
  const live = path.join(dir, 'live');
  // The receiver as the sync talks to it, in-process for the test: one request per run, like a line over SSH.
  const receiver = {
    request(body) {
      const run = spawnSync(python, [receiverScript, 'serve'], { input: JSON.stringify({ ...body, id: 1 }) + '\n', encoding: 'utf8', env: { ...process.env, FM_LIVE_DIR: live, FM_RELEASE_PUBLIC: release } });
      return Promise.resolve(JSON.parse(run.stdout.trim().split('\n').at(-1)));
    }
  };
  const manifest = () => JSON.parse(readFileSync(path.join(live, 'manifest.json'), 'utf8'));
  // A save as a sync sends it, straight to the receiver; a file the next release has.
  const put = (source, rel, text, base, extra = {}) => receiver.request({ op: 'batch', source, ops: [{ op: 'put', path: rel, sha: liveHash(rel, Buffer.from(text)), base, data: Buffer.from(text).toString('base64'), ...extra }] }).then((r) => r.results[0]);
  const releaseFile = (rel, text) => { mkdirSync(path.dirname(path.join(release, rel)), { recursive: true }); writeFileSync(path.join(release, rel), text); };
  return { dir, repo, release, live, write, receiver, manifest, put, releaseFile };
}

test('only changed browser files are sent; pages, server code and unchanged files wait or stay', async () => {
  const s = scratch();
  try {
    s.write('public/libraries/a/a.css', '.a{color:blue}\r\n');
    s.write('public/libraries/c/c.svg', '<svg/>');
    s.write('public/portal/index.php', '<?php echo 2;\n');
    s.write('public/v1/server.ts', 'export const x = 1;\n');
    const { files, rollout } = await desiredFiles(s.repo, 'canonical');
    assert.deepEqual(Object.keys(files).sort(), ['libraries/a/a.css', 'libraries/c/c.svg']);
    assert.equal(files['libraries/a/a.css'].sha, liveHash('x.css', Buffer.from('.a{color:blue}\n')), 'line endings are folded');
    assert.equal(files['libraries/a/a.css'].base, liveHash('x.css', Buffer.from('.a{color:red}\n')));
    assert.equal(files['libraries/c/c.svg'].base, null);
    assert.deepEqual(rollout, ['portal/index.php', 'v1/server.ts']);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('the receiver serves edits, refuses one the release changed, and retires files on release or revert', { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  const log = [];
  const memo = new Map();
  try {
    s.write('public/libraries/a/a.css', '.a{color:blue}\n');
    s.write('public/libraries/c/c.svg', '<svg/>');
    await reconcile(s.repo, 'canonical', s.receiver, memo, (line) => log.push(line));
    assert.deepEqual(Object.keys(s.manifest().files).sort(), ['libraries/a/a.css', 'libraries/c/c.svg']);
    assert.equal(readFileSync(path.join(s.live, 'public/libraries/a/a.css'), 'utf8'), '.a{color:blue}\n');
    const gen = s.manifest().gen;
    await reconcile(s.repo, 'canonical', s.receiver, memo, (line) => log.push(line));
    assert.equal(s.manifest().gen, gen, 'nothing changed, nothing written');

    // Someone else's release changed b.js after this checkout's base: an edit to it is refused, never served.
    writeFileSync(path.join(s.release, 'libraries/b/b.js'), 'export const b = 2;\n');
    s.write('public/libraries/b/b.js', 'export const b = 3;\n');
    const { results } = await reconcile(s.repo, 'canonical', s.receiver, memo, (line) => log.push(line));
    assert.equal(results.find((r) => r.path === 'libraries/b/b.js').error, 'dev-differs');
    assert.ok(!existsSync(path.join(s.live, 'public/libraries/b/b.js')));
    assert.ok(log.some((line) => line.startsWith('REFUSED  libraries/b/b.js')));

    // A rollout ships a.css: the check retires it as released; a change under c.svg parks it.
    writeFileSync(path.join(s.release, 'libraries/a/a.css'), '.a{color:blue}\r\n');
    mkdirSync(path.join(s.release, 'libraries/c'), { recursive: true });
    writeFileSync(path.join(s.release, 'libraries/c/c.svg'), '<svg id="other"/>');
    const checked = await s.receiver.request({ op: 'check' });
    assert.deepEqual(checked.retired, { 'libraries/a/a.css': 'released', 'libraries/c/c.svg': 'parked' });
    assert.deepEqual(s.manifest().files, {});
    assert.equal(s.manifest().retired['libraries/a/a.css'].reason, 'released');
    assert.ok(!existsSync(path.join(s.live, 'public/libraries/a/a.css')));

    // A file put back to its base leaves the layer.
    rmSync(path.join(s.release, 'libraries/c'), { recursive: true });
    await reconcile(s.repo, 'canonical', s.receiver, new Map(), () => {});
    assert.ok(s.manifest().files['libraries/c/c.svg']);
    rmSync(path.join(s.repo, 'public/libraries/c'), { recursive: true });
    await reconcile(s.repo, 'canonical', s.receiver, new Map(), () => {});
    assert.equal(s.manifest().files['libraries/c/c.svg'], undefined);
    assert.equal(s.manifest().retired['libraries/c/c.svg'].reason, 'reverted');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('the receiver writes only browser files inside the layer', { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    const put = (rel, text) => s.receiver.request({ op: 'batch', ops: [{ op: 'put', path: rel, sha: liveHash(rel, Buffer.from(text)), base: null, data: Buffer.from(text).toString('base64') }] }).then((r) => r.results[0]);
    for (const rel of ['portal/index.php', 'v1/dist/src/server.js', 'storage/x.png', '../etc/x.js', 'libraries/../../x.js', '/abs/x.js', 'libraries/.hidden.js', 'page.html']) {
      assert.equal((await put(rel, 'x')).error, 'not-a-browser-file', rel);
    }
    assert.equal((await s.receiver.request({ op: 'batch', ops: [{ op: 'put', path: 'libraries/z.js', sha: 'f'.repeat(40), base: null, data: 'eA==' }] })).results[0].error, 'bad-content');
    assert.equal((await put('libraries/z/z.js', 'x')).state, 'live');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('two checkouts share the layer: each keeps its own files and cannot overwrite each other', { skip: !python && 'needs Python 3' }, async () => {
  const one = scratch();
  try {
    const log = [];
    const other = path.join(one.dir, 'other');
    spawnSync('git', ['clone', '-q', one.repo, other]);
    spawnSync('git', ['branch', '-q', 'canonical', 'origin/canonical'], { cwd: other });
    one.write('public/libraries/a/a.css', '.a{color:blue}\n');
    await reconcile(one.repo, 'canonical', one.receiver, new Map(), () => {}, 'pc');
    mkdirSync(path.join(other, 'public/libraries/c'), { recursive: true });
    writeFileSync(path.join(other, 'public/libraries/c/c.svg'), '<svg/>');
    writeFileSync(path.join(other, 'public/libraries/a/a.css'), '.a{color:green}\n');
    const { results } = await reconcile(other, 'canonical', one.receiver, new Map(), (line) => log.push(line), 'droplet');
    assert.equal(results.find((r) => r.path === 'libraries/a/a.css').error, 'owned-by-other');
    assert.ok(log.some((line) => line.includes('pc has its own copy live')));
    const files = one.manifest().files;
    assert.deepEqual(Object.keys(files).sort(), ['libraries/a/a.css', 'libraries/c/c.svg']);
    assert.equal(files['libraries/a/a.css'].source, 'pc');
    assert.equal(files['libraries/c/c.svg'].source, 'droplet');
    assert.equal(readFileSync(path.join(one.live, 'public/libraries/a/a.css'), 'utf8'), '.a{color:blue}\n');
    // The pc's next pass leaves the droplet's file alone; a forced remove takes the pc's out.
    await reconcile(one.repo, 'canonical', one.receiver, new Map(), () => {}, 'pc');
    assert.ok(one.manifest().files['libraries/c/c.svg']);
    assert.equal((await one.receiver.request({ op: 'batch', source: 'droplet', ops: [{ op: 'remove', path: 'libraries/a/a.css' }] })).results[0].error, 'owned-by-other');
    assert.equal((await one.receiver.request({ op: 'batch', source: 'droplet', ops: [{ op: 'remove', path: 'libraries/a/a.css', force: true }] })).results[0].state, 'removed');
    await reconcile(other, 'canonical', one.receiver, new Map(), () => {}, 'droplet');
    assert.equal(one.manifest().files['libraries/a/a.css'].source, 'droplet');
  } finally { rmSync(one.dir, { recursive: true, force: true }); }
});

test('a script edit that only touches its injected CSS swaps that <style> in place; anything else waits for a refresh', async () => {
  const { swapInlineStyle } = await import('../public/libraries/live-assets/live-assets.js');
  const source = (css, extra = '') => `const COLOR = '#667085';\nconst STYLES = \`\n  .tray{border:1px solid ${'${COLOR}'};padding:12px}\n  .title{color:${css}}\n\`;\nfunction draw(){ return 1${extra}; }\n`;
  const run = async (before, after) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (_url, { cache }) => ({ ok: true, text: async () => (cache === 'force-cache' ? before : after) });
    const style = { textContent: `\n  .tray{border:1px solid #667085;padding:12px}\n  .title{color:#101828}\n`, ownerDocument: { defaultView: { MutationObserver: class { observe() {} } } } };
    const win = { document: { querySelectorAll: () => [style] } };
    try { return { swapped: await swapInlineStyle(win, 'libraries/apps/x/app.js', new Set(['https://dev.1m8.ai/libraries/apps/x/app.js?v=1'])), css: style.textContent }; }
    finally { globalThis.fetch = realFetch; }
  };
  const css = await run(source('#101828'), source('#2563eb'));
  assert.equal(css.swapped, true);
  assert.equal(css.css, `\n  .tray{border:1px solid #667085;padding:12px}\n  .title{color:#2563eb}\n`, 'the page keeps its own ${COLOR} value');
  assert.equal((await run(source('#101828'), source('#101828', ' + 1'))).swapped, false, 'logic changed');
  assert.equal((await run(source('#101828'), source('#2563eb', ' + 1'))).swapped, false, 'CSS and logic changed');
  assert.equal((await run(source('#101828'), source('#101828').replace('${COLOR}', '${OTHER}'))).swapped, false, 'a ${...} changed');
  assert.equal((await run(source('#101828'), source('#101828'))).swapped, false, 'nothing changed');
});

test('a new platform release is offered as a refresh, never loaded by itself', async () => {
  const { createReleaseWatch } = await import('../public/libraries/live-assets/live-assets.js');
  const offered = [];
  let withdrawn = 0;
  const win = { location: { pathname: '/portal/', reload: () => assert.fail('a release must never reload the page') } };
  const watch = createReleaseWatch(win, { offer: (release) => offered.push(release), withdraw: () => { withdrawn += 1; } });
  assert.equal(watch.note('r1'), false, "the first release is the page's own");
  assert.equal(watch.note('r1'), false);
  assert.deepEqual(offered, []);

  assert.equal(watch.note('r2'), true, 'a new release waits for the person');
  assert.equal(watch.note('r2'), true);
  assert.deepEqual(offered, ['r2'], 'offered once');
  assert.equal(watch.note('r3'), true);
  assert.deepEqual(offered, ['r2', 'r3']);
  assert.equal(watch.note('r1'), false);
  assert.equal(watch.state().waiting, '', "a reconnect that reports the page's own release again withdraws the offer");
  assert.equal(withdrawn, 1);
});

test('a script change that cannot be swapped in place never reloads: it refetches and offers a refresh', async () => {
  const live = await import('../public/libraries/live-assets/live-assets.js');
  const realFetch = globalThis.fetch;
  const realWindow = globalThis.window;
  const realLocation = globalThis.location;
  const before = 'function draw(){ return 1; }\n';
  const after = 'function draw(){ return 2; }\n';
  const fetched = [];
  // The pill asks once whether the organization is in demo mode (/v1/platform/me): not here.
  globalThis.fetch = async (url, { cache } = {}) => {
    if (String(url) === '/v1/platform/me') return { ok: true, json: async () => ({ organization: { metadata: {} } }) };
    fetched.push(cache); return { ok: true, text: async () => (cache === 'force-cache' ? before : after) };
  };
  const url = 'https://dev.1m8.ai/libraries/apps/x/app.js?v=1';
  const appended = [];
  const el = () => ({ style: {}, setAttribute() {}, append(...kids) { this.kids = kids; this.firstChild = kids[0]; }, addEventListener() {}, remove() {} });
  const doc = { querySelectorAll: (sel) => (sel.startsWith('link[href]') ? [{ src: url }] : []), getElementById: () => null, createElement: el, body: { append: (node) => appended.push(node) } };
  const win = { document: doc, performance: { getEntriesByType: () => [] }, location: { href: 'https://dev.1m8.ai/portal/', pathname: '/portal/', reload: () => assert.fail('must not reload') } };
  win.top = win; win.parent = win;
  globalThis.window = win;
  globalThis.location = { origin: 'https://dev.1m8.ai', href: win.location.href };
  try {
    const done = await live.apply([{ path: 'libraries/apps/x/app.js', sha: null }]);
    assert.deepEqual(done.swapped, []);
    assert.deepEqual(done.needsRefresh, ['page']);
    assert.ok(fetched.includes('reload'), 'the new copy is refetched past the cache so the person\'s refresh runs it');
    assert.equal(live.pendingRefresh().frames, 1);
    assert.deepEqual(live.pendingRefresh().names, ['app.js']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(appended.length, 1, 'one pill');
    assert.equal(appended[0].title, 'Update ready: app.js', 'what is waiting is the tooltip, not visible text');
  } finally {
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete globalThis.window; else globalThis.window = realWindow;
    if (realLocation === undefined) delete globalThis.location; else globalThis.location = realLocation;
  }
});

test('an organization in demo mode gets no Refresh pill; what is waiting still waits', async () => {
  // A fresh copy of the module, so its demo mode answer is its own.
  const live = await import('../public/libraries/live-assets/live-assets.js?demo-mode');
  const realFetch = globalThis.fetch, realWindow = globalThis.window;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); return { ok: true, json: async () => ({ organization: { metadata: { demo_mode: true } } }) }; };
  const appended = [];
  const el = () => ({ style: {}, setAttribute() {}, append(...kids) { this.kids = kids; this.firstChild = kids[0]; }, addEventListener() {}, remove() {} });
  const doc = { getElementById: () => null, createElement: el, body: { append: (node) => appended.push(node) } };
  const win = { document: doc }; win.top = win; win.parent = win;
  globalThis.window = win;
  try {
    live.offerRefresh({ release: 'r2' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    live.offerRefresh({ release: 'r3' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(appended.length, 0, 'no pill');
    assert.equal(live.pendingRefresh().release, 'r3', 'the release still waits for a refresh of their own');
    assert.deepEqual(asked, ['/v1/platform/me'], 'asked once');
  } finally {
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete globalThis.window; else globalThis.window = realWindow;
  }
});

test('a script a hot handler can swap in place (a setup step module) is applied without a refresh', async () => {
  const live = await import('../public/libraries/live-assets/live-assets.js');
  const realFetch = globalThis.fetch, realWindow = globalThis.window, realLocation = globalThis.location;
  let version = 'export function mount(){ return 1; }\n';
  globalThis.fetch = async (_url, { cache } = {}) => ({ ok: true, text: async () => (cache === 'force-cache' ? 'export function mount(){ return 0; }\n' : version) });
  const url = 'https://dev.1m8.ai/libraries/guided-experiences/appointments-setup.js?v=1';
  const appended = [];
  const doc = { querySelectorAll: (sel) => (sel.startsWith('link[href]') ? [{ src: url }] : []), getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {}, append() {}, addEventListener() {}, remove() {} }), body: { append: (node) => appended.push(node) } };
  const calls = [];
  const win = { document: doc, performance: { getEntriesByType: () => [] }, location: { href: 'https://dev.1m8.ai/portal/', pathname: '/portal/', reload: () => assert.fail('must not reload') },
    __fmHotHandlers: [async (path) => { calls.push(path); return path === 'libraries/guided-experiences/appointments-setup.js'; }] };
  win.top = win; win.parent = win;
  globalThis.window = win;
  globalThis.location = { origin: 'https://dev.1m8.ai', href: win.location.href };
  try {
    const done = await live.apply([{ path: 'libraries/guided-experiences/appointments-setup.js', sha: 'first' }]);
    assert.deepEqual(calls, ['libraries/guided-experiences/appointments-setup.js']);
    assert.deepEqual(done.swapped, ['libraries/guided-experiences/appointments-setup.js']);
    assert.deepEqual(done.needsRefresh, [], 'no refresh is offered for a hot-swapped module');
    assert.equal(appended.filter((node) => String(node.title || '').includes('appointments-setup.js')).length, 0);
    // A handler that declines leaves the old behaviour: refresh offered.
    win.__fmHotHandlers = [async () => false];
    version = 'export function mount(){ return 2; }\n';
    const again = await live.apply([{ path: 'libraries/guided-experiences/appointments-setup.js', sha: 'second' }]);
    assert.deepEqual(again.needsRefresh, ['page']);
  } finally {
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete globalThis.window; else globalThis.window = realWindow;
    if (realLocation === undefined) delete globalThis.location; else globalThis.location = realLocation;
  }
});

test('hot-edit signals: one file per setup, named as the page names it, never baked into a release', async () => {
  const { hotFile, signalBytes } = await import('../tools/live-layer/hot-edit.mjs');
  assert.equal(hotFile('appointments.setup'), 'libraries/hot-edits/appointments.setup.json');
  assert.equal(hotFile('a b/c'), 'libraries/hot-edits/a_b_c.json');
  const signal = JSON.parse(signalBytes({ id: 'appointments.setup', step: 'kinds', note: 'bigger tiles' }).toString());
  assert.equal(signal.state, 'working'); assert.equal(signal.step, 'kinds'); assert.ok(Date.parse(signal.at));
  const page = readFileSync(new URL('../public/libraries/guided-experiences/guided-setup.js', import.meta.url), 'utf8');
  assert.match(page, /HOT_DIR = 'libraries\/hot-edits\/'/);
  assert.match(page, /String\(id\)\.replace\(\/\[\^A-Za-z0-9\._-\]\/g, '_'\) \+ '\.json'/, 'the page names the file as hotFile does');
  const router = readFileSync(new URL('../tools/dev-push/router/live.mjs', import.meta.url), 'utf8');
  assert.match(router, /startsWith\("libraries\/hot-edits\/"\)/, 'the router leaves signals out of releases');
});

const hash = (rel, text) => liveHash(rel, Buffer.from(text));

test('every accepted save is journaled by content; old unreferenced journal bytes are pruned', { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    writeFileSync(path.join(s.dir, 'release.env'), 'RELEASE_ID=r1\nRELEASE_COMMIT=c0ffee\n');
    s.write('public/libraries/a/a.css', '.a{color:blue}\n');
    await reconcile(s.repo, 'canonical', s.receiver, new Map(), () => {});
    const sha = hash('a.css', '.a{color:blue}\n');
    assert.equal(readFileSync(path.join(s.live, 'journal', sha), 'utf8'), '.a{color:blue}\n');
    const entry = s.manifest().files['libraries/a/a.css'];
    assert.equal(entry.release, 'c0ffee', 'the release the save was accepted on');
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: s.repo, encoding: 'utf8' }).stdout.trim();
    assert.equal(entry.commit, head, "the sender's base commit");
    assert.deepEqual(s.manifest().history['libraries/a/a.css'].map((item) => item.sha), [sha]);

    const old = Date.now() / 1000 - 15 * 86400;
    const stale = path.join(s.live, 'journal', 'f'.repeat(40));
    writeFileSync(stale, 'gone');
    utimesSync(stale, old, old);
    utimesSync(path.join(s.live, 'journal', sha), old, old);
    await s.receiver.request({ op: 'check' });
    assert.ok(!existsSync(stale), 'old and unreferenced');
    assert.ok(existsSync(path.join(s.live, 'journal', sha)), 'old but still live');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a release that changes a live file parks it: not served, bytes kept, until merged or cleared', { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    const rel = 'libraries/b/b.js';
    const base = hash(rel, 'export const b = 1;\n');
    assert.equal((await s.put('pc', rel, 'export const b = 3;\n', base, { commit: 'abc' })).state, 'live');
    s.releaseFile(rel, 'export const b = 2;\n');
    assert.deepEqual((await s.receiver.request({ op: 'check' })).retired, { [rel]: 'parked' });
    const m = s.manifest();
    assert.equal(m.files[rel], undefined);
    assert.ok(!existsSync(path.join(s.live, 'public', rel)), 'the page falls back to the release');
    assert.equal(m.retired[rel].reason, 'parked', 'pages are told it left (sha null)');
    const sha = hash(rel, 'export const b = 3;\n');
    assert.deepEqual({ ...m.parked[rel], at: 0, release: '' }, { sha, base, source: 'pc', at: 0, release: '', commit: 'abc', reason: 'conflict', parked_gen: m.gen });
    const blob = await s.receiver.request({ op: 'blob', sha });
    assert.equal(Buffer.from(blob.data, 'base64').toString(), 'export const b = 3;\n');
    assert.equal((await s.receiver.request({ op: 'blob', sha: 'e'.repeat(40) })).error, 'no-blob');
    assert.deepEqual(Object.keys((await s.receiver.request({ op: 'list' })).parked), [rel]);

    // The owner's next stale save is refused and changes nothing; another sync cannot remove the parked save.
    assert.equal((await s.put('pc', rel, 'export const b = 4;\n', base)).error, 'dev-differs');
    assert.equal(s.manifest().parked[rel].sha, sha);
    assert.equal((await s.receiver.request({ op: 'batch', source: 'droplet', ops: [{ op: 'remove', path: rel }] })).results[0].error, 'owned-by-other');
    assert.equal((await s.receiver.request({ op: 'unpark', path: 'libraries/x.js' })).error, 'not-parked');
    assert.equal((await s.receiver.request({ op: 'unpark', path: rel })).state, 'unparked');
    assert.deepEqual(s.manifest().parked, {});
    assert.equal(s.manifest().retired[rel].reason, 'reverted');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test("another sync's stale save never retires or parks the owner's live file", { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    const rel = 'libraries/a/a.css';
    const base = hash(rel, '.a{color:red}\n');
    await s.put('pc', rel, '.a{color:blue}\n', base);
    s.releaseFile(rel, '.a{color:pink}\n');
    const gen = s.manifest().gen;
    assert.equal((await s.put('droplet', rel, '.a{color:green}\n', base)).error, 'dev-differs');
    assert.equal((await s.put('droplet', rel, '.a{color:pink}\n', base)).state, 'released');
    assert.equal(s.manifest().gen, gen, 'nothing written');
    assert.equal(s.manifest().files[rel].source, 'pc');
    assert.equal(readFileSync(path.join(s.live, 'public', rel), 'utf8'), '.a{color:blue}\n');
    // The check parks the owner's file; its bytes are not lost.
    await s.receiver.request({ op: 'check' });
    assert.equal(s.manifest().parked[rel].source, 'pc');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('the router exports, bakes and reports merged saves; the owner keeps editing on top of the release', { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    writeFileSync(path.join(s.dir, 'release.env'), 'RELEASE_ID=r1\n');
    const rel = 'libraries/a/a.css', parkedRel = 'libraries/b/b.js';
    const base = hash(rel, '.a{color:red}\n');
    const v1 = '.a{color:blue}\n', v2 = '.a{color:navy}\n', v3 = '.a{color:teal}\n';
    await s.put('pc', rel, v1, base);
    await s.put('pc', parkedRel, 'export const b = 3;\n', hash(parkedRel, 'export const b = 1;\n'));
    s.releaseFile(parkedRel, 'export const b = 2;\n');
    await s.receiver.request({ op: 'check' });

    const exported = await s.receiver.request({ op: 'export' });
    assert.equal(exported.release, 'r1');
    assert.deepEqual(Object.keys(exported.files), [rel]);
    assert.deepEqual(Object.keys(exported.parked), [parkedRel]);
    for (const entry of [exported.files[rel], exported.parked[parkedRel]]) {
      for (const key of ['sha', 'base', 'source', 'at', 'release']) assert.ok(key in entry, key);
      assert.ok((await s.receiver.request({ op: 'blob', sha: entry.sha })).ok);
    }

    // The owner saves again while the router bakes v1 and the parked b.js into release r2.
    await s.put('pc', rel, v2, base);
    s.releaseFile(rel, v1);
    s.releaseFile(parkedRel, 'export const b = 3;\n');
    writeFileSync(path.join(s.dir, 'release.env'), 'RELEASE_ID=r2\n');
    const merged = await s.receiver.request({ op: 'merged', release: 'r2', files: { [rel]: exported.files[rel].sha, [parkedRel]: exported.parked[parkedRel].sha, 'libraries/none.js': 'a'.repeat(40) } });
    assert.equal(merged.results[rel].state, 'continues');
    assert.equal(merged.results[parkedRel].state, 'unparked');
    assert.equal(merged.results['libraries/none.js'].ok, false);
    let m = s.manifest();
    assert.deepEqual(m.parked, {});
    assert.equal(m.retired[parkedRel].reason, 'released');
    assert.equal(m.files[rel].sha, hash(rel, v2), 'the newer save stays live');
    assert.equal(m.files[rel].base, hash(rel, v1), 'on top of the release');
    assert.equal((await s.receiver.request({ op: 'check' })).retired[rel], undefined);

    // A save still based on the old base continues: the release's copy is this sync's own earlier save.
    assert.equal((await s.put('pc', rel, v3, base)).state, 'live');
    m = s.manifest();
    assert.equal(m.files[rel].base, hash(rel, v1));
    assert.equal(m.files[rel].release, 'r2');
    assert.equal((await s.put('droplet', 'libraries/d.css', '.d{}\n', hash(rel, '.x{}\n'))).error, 'dev-differs');

    // Without a merged report, a check after a release that has an earlier save of the owner's also continues.
    s.releaseFile(rel, v2);
    assert.equal((await s.receiver.request({ op: 'check' })).retired[rel], undefined);
    assert.equal(s.manifest().files[rel].base, hash(rel, v2));

    // The router bakes v3 next; its merged report retires it as released.
    s.releaseFile(rel, v3);
    assert.equal((await s.receiver.request({ op: 'merged', release: 'r3', files: { [rel]: hash(rel, v3) } })).results[rel].state, 'released');
    assert.equal(s.manifest().files[rel], undefined);
    assert.equal(s.manifest().retired[rel].reason, 'released');
    assert.ok(!existsSync(path.join(s.live, 'public', rel)));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test("a continuation is only for the sync's own earlier save", { skip: !python && 'needs Python 3' }, async () => {
  const s = scratch();
  try {
    const rel = 'libraries/a/a.css';
    const base = hash(rel, '.a{color:red}\n');
    await s.put('pc', rel, '.a{color:blue}\n', base);
    s.releaseFile(rel, '.a{color:blue}\n');
    await s.receiver.request({ op: 'check' });
    assert.equal(s.manifest().files[rel], undefined, 'released');
    assert.equal((await s.put('droplet', rel, '.a{color:green}\n', base)).error, 'dev-differs');
    const accepted = await s.put('pc', rel, '.a{color:green}\n', base);
    assert.equal(accepted.state, 'live');
    assert.equal(s.manifest().files[rel].base, hash(rel, '.a{color:blue}\n'));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});
