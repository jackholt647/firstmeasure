// GP-202: the workspace boot cover recovers by itself. A boot read that never
// answers is aborted and asked again (core.js loadBootCommerce), and a boot that
// stops moving is reloaded once by the cover's inline script in index.php, the
// way a person's Reload fixes it, unless the server is down or it just did.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function coverScript() {
  const html = read('public/portal/index.php');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const script = scripts.find((source) => source.includes("getElementById('fmPlatformBootCover')") && source.includes('fm:boot-self-reload'));
  assert.ok(script, 'the boot cover script is in index.php');
  return script;
}

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

function coverPage({ server = 'up', visible = true, online = true, reloadedAgo = null } = {}) {
  const classes = new Set();
  const cover = {
    isConnected: true,
    dataset: { state: 'loading' },
    classList: { contains: (name) => classes.has(name), add: (name) => classes.add(name) },
    querySelector: () => ({ addEventListener() {} })
  };
  const storage = new Map();
  if (reloadedAgo != null) storage.set('fm:boot-self-reload', String(Date.now() - reloadedAgo));
  const page = { reloads: 0, checks: [], cover, storage, server };
  const context = {
    document: { getElementById: (id) => (id === 'fmPlatformBootCover' ? cover : null), visibilityState: visible ? 'visible' : 'hidden' },
    navigator: { onLine: online },
    sessionStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    location: { reload: () => { page.reloads++; } },
    AbortController,
    setTimeout, clearTimeout, setInterval, clearInterval, Date,
    fetch: (url, options) => {
      page.checks.push({ url, method: options.method });
      if (page.server === 'up') return Promise.resolve({ ok: true });
      if (page.server === 'down') return Promise.reject(new TypeError('Failed to fetch'));
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
  };
  context.window = context;
  vm.runInNewContext(coverScript(), context);
  page.progress = () => context.fmBootProgress();
  return page;
}

async function advance(ms) {
  for (let left = ms; left > 0; left -= 1000) { mock.timers.tick(Math.min(1000, left)); await flush(); }
}

test('a boot that stops moving reloads itself once when the server answers', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_790_000_000_000 });
  t.after(() => mock.timers.reset());
  const page = coverPage();
  await advance(25000);
  assert.equal(page.cover.dataset.state, 'slow');
  assert.equal(page.reloads, 0, 'not before 30 s');
  await advance(10000);
  assert.equal(page.reloads, 1);
  assert.deepEqual(page.checks, [{ url: '/v1/health/ready', method: 'HEAD' }]);
  assert.ok(Number(page.storage.get('fm:boot-self-reload')) > 0);
  await advance(60000);
  assert.equal(page.reloads, 1, 'only once');
});

test('a stuck check (this page cannot reach anything) is a stall: it reloads too', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_790_000_000_000 });
  t.after(() => mock.timers.reset());
  const page = coverPage({ server: 'stalled' });
  await advance(45000);
  assert.equal(page.reloads, 1);
});

test('a boot that keeps moving, a server that is down, a hidden or offline tab, or a recent self reload is left alone', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_790_000_000_000 });
  t.after(() => mock.timers.reset());
  const moving = coverPage();
  for (let i = 0; i < 12; i++) { await advance(10000); moving.progress(); }
  assert.equal(moving.reloads, 0, 'progress every 10 s');
  const down = coverPage({ server: 'down' });
  await advance(120000);
  assert.equal(down.reloads, 0, 'server down');
  assert.ok(down.checks.length >= 2, 'it keeps checking');
  down.server = 'up';
  await advance(20000);
  assert.equal(down.reloads, 1, 'reloads once the server answers');
  for (const options of [{ visible: false }, { online: false }, { reloadedAgo: 0 }]) {
    const page = coverPage(options);
    await advance(90000);
    assert.equal(page.reloads, 0, JSON.stringify(options));
  }
  const done = coverPage();
  await advance(10000);
  done.cover.classList.add('is-leaving');
  await advance(60000);
  assert.equal(done.reloads, 0, 'boot finished');
});

test('a commerce read that never answers is aborted at its deadline and asked again', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_790_000_000_000 });
  t.after(() => mock.timers.reset());
  const core = read('public/portal/scripts/core.js');
  const start = core.indexOf('  const BOOT_RETRY_DELAYS=');
  const end = core.indexOf('\n  // Boot\n', start);
  assert.ok(start > 0 && end > start, 'loadBootCommerce is in core.js');
  const requests = [];
  let committed = null, progress = 0;
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const context = {
    AbortController, setTimeout, clearTimeout, Promise, console: { warn() {} },
    document: { ...listeners, visibilityState: 'visible' },
    showBootCoverSlow() {}, checkSession: async () => true,
    window: {
      ...listeners,
      fmBootProgress: () => { progress++; },
      PlatformCommerce: { set: (value) => { committed = value; return value; } },
      PlatformAPI: {
        baseUrl: () => '/v1/platform',
        request: (url, options = {}) => {
          requests.push({ url, signal: options.signal });
          // The first attempt stalls for good; only its abort ends it.
          if (requests.length === 1) return new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
          return Promise.resolve({ commerce: { currency: 'USD' } });
        }
      }
    }
  };
  vm.runInNewContext(`${core.slice(start, end)}\nglobalThis.loaded = loadBootCommerce('org_1');`, context);
  await advance(11000);
  assert.equal(requests.length, 1);
  assert.equal(committed, null);
  await advance(4000);
  assert.equal(requests.length, 2, 'a fresh request after the deadline');
  assert.ok(requests[0].signal.aborted, 'the stalled one was aborted');
  assert.deepEqual(await context.loaded, { currency: 'USD' });
  assert.equal(progress, 1);
});
