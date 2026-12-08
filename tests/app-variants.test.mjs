// Split-test versions of an app (GP-607): a manifest entry lists versions, the first being the control; the person's
// pick (`app_variants` in their preferences) is followed only for the development tools audience (the dev console is
// on the page), so everyone else, demo mode and production always get the control. Runs the app runtime in a stub
// window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Values from the stub window are of another realm: compare them as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/app-runtime/firstmate-embeddable-apps.js'), 'utf8');

function runtime({ dev = false, picks = {}, preferences = null } = {}){
  const session = new Map();
  const listeners = new Map();
  const events = [];
  const patches = [];
  const window = {
    location: { href: 'https://dev.1m8.ai/portal/', origin: 'https://dev.1m8.ai', hostname: 'dev.1m8.ai' },
    Portal: { currentUser: { identity: { preferences: preferences || { app_variants: picks } } } },
    sessionStorage: { getItem: (key) => session.get(key) ?? null, setItem: (key, value) => session.set(key, String(value)) },
    frames: { length: 0 },
    PlatformAPI: { preferences: { patch: async (body) => {
      patches.push(JSON.parse(JSON.stringify(body)));
      const next = { ...window.Portal.currentUser.identity.preferences.app_variants };
      for (const [id, value] of Object.entries(body.app_variants || {})) { if (value) next[id] = value; else delete next[id]; }
      return { preferences: { app_variants: next } };
    } } },
    addEventListener(type, fn){ listeners.set(type, [...(listeners.get(type) || []), fn]); },
    removeEventListener(){},
    dispatchEvent(event){ events.push(event); for (const fn of listeners.get(event.type) || []) fn(event); return true; },
    matchMedia: () => ({ matches: false, addEventListener(){} }),
    innerWidth: 1280,
    innerHeight: 800,
    navigator: { userAgent: 'node' }
  };
  window.top = window;
  if (dev) window.FirstMateDevConsole = {};
  const document = { currentScript: null, head: null, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({ style: {}, setAttribute(){}, append(){} }) };
  vm.runInNewContext(source, { window, document, location: window.location, console, URL, CustomEvent: class { constructor(type, init){ this.type = type; this.detail = init?.detail; } }, setTimeout, clearTimeout, structuredClone, BroadcastChannel: undefined });
  const apps = window.FirstMateEmbeddableApps;
  apps.registerManifest({ id: 'project.money', kind: 'project_modal_app', variants: [{ id: 'original', label: 'Original' }, { id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  const enabled = () => true;
  apps.registerApp({ id: 'project.money', title: 'Financials', order: 60, enabled, mount: () => ({ which: 'original' }) });
  apps.registerApp({ id: 'project.money', variant: 'a', mount: () => ({ which: 'a' }) });
  apps.registerApp({ id: 'project.money', variant: 'b', mount: () => ({ which: 'b' }) });
  return { window, apps, events, patches, enabled, session };
}

test('outside the development tools audience the control is the app, whatever was picked', async () => {
  const { apps } = runtime({ dev: false, picks: { 'project.money': 'a' } });
  assert.equal(apps.variants.picked('project.money'), 'original');
  assert.equal(apps.getApp('project.money').variant, 'original');
  assert.deepEqual(plain(apps.variants.list('project.money')), [], 'no versions listed, so More apps shows no marker');
  assert.equal(apps.variants.marker('project.money'), '');
  assert.equal(await apps.variants.pick('project.money', 'b'), false, 'nobody else can pick');
});

test('for the dev audience the picked version is the app and keeps the control\'s name, place and switch', async () => {
  const { apps, enabled } = runtime({ dev: true, picks: { 'project.money': 'a' } });
  assert.equal(apps.variants.picked('project.money'), 'a');
  const app = apps.getApp('project.money');
  assert.equal(app.variant, 'a');
  assert.equal(app.title, 'Financials');
  assert.equal(app.order, 60);
  assert.equal(app.enabled, enabled);
  assert.deepEqual(plain(apps.variants.list('project.money').map((entry) => [entry.id, entry.active, entry.control])), [['original', false, true], ['a', true, false], ['b', false, false]]);
  assert.match(apps.variants.marker('project.money'), /data-fm-app-variant="project.money"[\s\S]*>A<\/button>$/);
});

test('picking a version installs it, tells the hosts and saves it; the control is saved as no pick', async () => {
  const { apps, events, patches } = runtime({ dev: true });
  assert.equal(apps.getApp('project.money').variant, 'original');
  assert.equal(await apps.variants.pick('project.money', 'b'), true);
  assert.equal(apps.getApp('project.money').variant, 'b');
  assert.deepEqual(plain(events.filter((event) => event.type === 'fm:embeddable-apps:variant-changed').map((event) => event.detail)), [{ appId: 'project.money', variant: 'b' }]);
  await apps.variants.pick('project.money', 'original');
  assert.equal(apps.getApp('project.money').variant, 'original');
  assert.deepEqual(patches, [{ app_variants: { 'project.money': 'b' } }, { app_variants: { 'project.money': null } }]);
  assert.equal(await apps.variants.pick('project.money', 'z'), false, 'only a declared version');
});

test('an app with one version has no marker', () => {
  const { apps } = runtime({ dev: true });
  apps.registerManifest({ id: 'project.docs', kind: 'project_modal_app' });
  apps.registerApp({ id: 'project.docs', mount(){} });
  assert.deepEqual(plain(apps.variants.list('project.docs')), []);
  assert.equal(apps.getApp('project.docs').variant, undefined);
});

test('each browser tab keeps its own pick, so two tabs show two versions side by side; a new tab starts from the last pick', async () => {
  const preferences = { app_variants: {} };
  const first = runtime({ dev: true, preferences });
  const second = runtime({ dev: true, preferences });
  await first.apps.variants.pick('project.money', 'a');
  await second.apps.variants.pick('project.money', 'b');
  assert.equal(first.apps.variants.picked('project.money'), 'a', 'the first tab keeps A');
  assert.equal(second.apps.variants.picked('project.money'), 'b');
  assert.equal(JSON.parse(first.session.get('fm-app-variants'))['project.money'], 'a');
  const third = runtime({ dev: true, preferences: { app_variants: { 'project.money': 'b' } } });
  assert.equal(third.apps.variants.picked('project.money'), 'b', 'a new tab starts from the saved pick');
  await first.apps.variants.pick('project.money', 'original');
  assert.equal(first.apps.variants.picked('project.money'), 'original', 'Original in this tab even while the saved pick differs elsewhere');
});

test('with a version other than the page-start file as control, the tab is listed at once and opens in the control (GP-607, C primary)', async () => {
  for (const dev of [false, true]) {
    const { apps, window } = runtime({ dev });
    // A second app, laid out the way project.money is now: C is the control, the Original loads at page start.
    apps.registerManifest({ id: 'project.fin', kind: 'project_modal_app', variants: [{ id: 'c', label: 'C' }, { id: 'original', label: 'Original' }] });
    apps.registerApp({ id: 'project.fin', kind: 'project_modal_app', visible: false }); // the manifest's placeholder
    assert.equal(apps.getApp('project.fin').variant, undefined, 'a placeholder without code is not a version');
    const enabled = () => true;
    apps.registerApp({ id: 'project.fin', variant: 'original', title: 'Financials', visible: true, enabled, mount: () => ({ which: 'original' }) });
    assert.equal(apps.getApp('project.fin').variant, 'original', 'the page-start version lists the tab until the pick loads');
    assert.equal(apps.getApp('project.fin').visible, true);
    // What loading the control's files does: it registers itself as the control, which is the pick.
    apps.registerApp({ id: 'project.fin', variant: 'c', title: 'Financials', visible: true, enabled, mount: () => ({ which: 'c' }) });
    assert.equal(apps.variants.picked('project.fin'), 'c', dev ? 'the dev audience with no pick' : 'everyone else');
    assert.equal(apps.getApp('project.fin').variant, 'c');
    apps.registerApp({ id: 'project.fin', variant: 'original', visible: true, mount: () => ({ which: 'original' }) });
    assert.equal(apps.getApp('project.fin').variant, 'c', 'a version that is not the pick does not replace it');
    void window;
  }
});
