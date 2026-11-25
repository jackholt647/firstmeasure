// GP-270: black system bars while a black full-screen surface is up (native/firstmate/README.md, "System bars").
// The real bridge (public/libraries/phone-features/phone-features.js) against a stand-in for the app's host, and the
// surfaces that hold the bars.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const file = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const BRIDGE = file('public/libraries/phone-features/phone-features.js');
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A page in the app: the host answers `info` with `capabilities` and records every systemBars call. */
function page(capabilities = ['systemBars']) {
  const calls = [];
  const listeners = new Map();
  const target = () => ({
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(event) { for (const fn of listeners.get(event.type) || []) fn(event); return true; }
  });
  const root = Object.assign(target(), {
    FirstMeasureNative: {
      postMessage(raw) {
        const call = JSON.parse(raw);
        const result = call.method === 'info' ? { bridgeVersion: 1, platform: 'android', capabilities } : true;
        if (call.method === 'systemBars') calls.push(call.payload);
        setTimeout(() => root.FirstMeasureNative.onmessage({ data: JSON.stringify({ id: call.id, result }) }), 0);
      }
    },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    crypto: globalThis.crypto, setTimeout, clearTimeout, URL, Blob, location: { href: 'https://app.test/portal/', origin: 'https://app.test' }
  });
  root.window = root;
  vm.runInNewContext(BRIDGE, root);
  /** A frame's window: only what darkSystemBars uses of its owner. */
  const frame = () => { const own = new Map(); return { addEventListener: (t, fn) => own.set(t, fn), removeEventListener: (t) => own.delete(t), fire: (t) => own.get(t)?.() }; };
  return { features: root.PhoneFeatures, calls, frame };
}

test('the bars are black while any holder is open and the app\'s own after the last lets go', async () => {
  const { features, calls } = page();
  const viewer = features.darkSystemBars();
  const editor = features.darkSystemBars();
  await settle();
  assert.deepEqual(calls, [{ top: true, bottom: true }]);
  editor();
  editor();
  await settle();
  assert.equal(calls.length, 1, 'a nested holder letting go (twice) leaves them black');
  viewer();
  await settle();
  assert.deepEqual(calls.at(-1), { top: false, bottom: false });
});

test('a camera under a host\'s header holds only the bottom bar', async () => {
  const { features, calls } = page();
  const camera = features.darkSystemBars({ top: false, bottom: true });
  await settle();
  assert.deepEqual(calls, [{ top: false, bottom: true }]);
  const viewer = features.darkSystemBars();
  await settle();
  assert.deepEqual(calls.at(-1), { top: true, bottom: true });
  viewer();
  await settle();
  assert.deepEqual(calls.at(-1), { top: false, bottom: true });
  camera();
  await settle();
  assert.deepEqual(calls.at(-1), { top: false, bottom: false });
});

test('a holder in a frame that goes away lets go', async () => {
  const { features, calls, frame } = page();
  const win = frame();
  features.darkSystemBars({ owner: win });
  await settle();
  win.fire('pagehide');
  await settle();
  assert.deepEqual(calls.at(-1), { top: false, bottom: false });
});

test('an app build without the capability is never asked', async () => {
  const { features, calls } = page([]);
  const release = features.darkSystemBars();
  await settle();
  release();
  await settle();
  assert.deepEqual(calls, []);
});

test('the black surfaces hold the bars and both apps answer systemBars', () => {
  const markup = file('public/libraries/markup/firstmate-markup.js');
  assert.match(markup, /this\.setDarkBars\(this\.mobile && !this\.inline\)/, 'the phone media viewer holds them');
  assert.match(markup, /close\(\)\{\s*if \(this\.closed\) return;\s*this\.closed = true;\s*this\.setDarkBars\(false\);/, 'closing the viewer lets go');
  const camera = file('public/libraries/camera-capture/camera-capture.js');
  assert.match(camera, /active = true;\s*holdBars\(\);/, 'the camera holds them when shown');
  assert.match(camera, /releaseBars\?\.\(\); releaseBars = null;/, 'and lets go when hidden');
  const video = file('public/libraries/video-editor/firstmate-video-editor.js');
  assert.match(video, /this\.setDarkBars\(this\.phone\)/);
  assert.match(video, /this\.setDarkBars\(false\)/);
  const android = file('native/firstmate/android/app/src/main/java/ai/firstmeasure/mobile/MainActivity.java');
  assert.match(android, /"systemBars"\)\);/, 'Android advertises the capability');
  assert.match(android, /case "systemBars":systemBars\(payload\.optBoolean\("top"\),payload\.optBoolean\("bottom"\)\)/);
  assert.match(android, /onPageStarted[^\n]*systemBars\(false,false\)/, 'a page load returns Android to its own bars');
  const ios = file('native/firstmate/ios/Sources/PortalController.swift');
  assert.match(ios, /"offlineShell", "systemBars"\]/, 'iOS advertises the capability');
  assert.match(ios, /case "systemBars": systemBars\(top:/);
  assert.match(ios, /didCommit[^\n]*systemBars\(top: false, bottom: false\)/, 'a page load returns iOS to its own bars');
});
