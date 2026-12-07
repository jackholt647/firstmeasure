// Financials version B (GP-609, a split-test version of project.money, GP-607): the file registers as version `b`,
// keeps to its own names (it shares the page with the Original) and its global listeners do nothing until it is
// mounted. Runs money/project-b.js in a stub window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const file = 'public/libraries/apps/money/project-b.js';
const source = fs.readFileSync(path.join(root, file), 'utf8');

function load(){
  const listeners = [];
  const registered = [];
  const handlers = [];
  const window = {
    Portal: { navigation: { registerHandler: (name, handler) => handlers.push([name, handler]), read: () => ({ project: 'p1', projectTab: 'money', receipt: 'r1' }) } },
    FirstMateEmbeddableApps: { registerApp: (app) => registered.push(app) },
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
    dispatchEvent(){ return true; }
  };
  window.top = window;
  vm.runInNewContext(source, { window, document: { getElementById: () => null, querySelector: () => null }, console, CustomEvent: class {}, Intl, setTimeout, clearTimeout });
  return { window, listeners, registered, handlers };
}

test('version B registers as project.money version b and draws its own loader', () => {
  const { registered } = load();
  assert.equal(registered.length, 1);
  const [app] = registered;
  assert.equal(app.id, 'project.money');
  assert.equal(app.variant, 'b');
  assert.equal(typeof app.mount, 'function');
  assert.equal(typeof app.panelHtml, 'function');
  assert.equal(app.enabled, undefined, 'the switch is the control\'s');
});

test('version B keeps to its own names beside the Original', () => {
  const { window, handlers } = load();
  assert.ok(window.Portal.modules.moneyTabB, 'Portal.modules.moneyTabB');
  assert.equal(window.Portal.modules.moneyTab, undefined);
  assert.equal(window.Portal.MoneyTab, undefined);
  assert.deepEqual(handlers.map(([name]) => name), ['project-money-b-route']);
  assert.doesNotMatch(source, /['"]money-tab-css['"]/, 'its own style element');
  assert.doesNotMatch(source, /class="mn-|\.mn-[a-z]/, 'every class is mnb-');
  assert.doesNotMatch(source, /AppSlots/, 'the Original\'s slot handlers (money.*) stay the Original\'s');
});

test('version B\'s global listeners and route handler do nothing until it is mounted', () => {
  const { listeners, handlers } = load();
  const keydown = listeners.find((entry) => entry.type === 'keydown');
  assert.ok(keydown, 'Escape and the receipt arrows');
  let prevented = false;
  keydown.fn({ key: 'Escape', defaultPrevented: false, preventDefault(){ prevented = true; }, stopImmediatePropagation(){ prevented = true; } });
  assert.equal(prevented, false, 'an unmounted version leaves Escape to the window');
  assert.doesNotThrow(() => handlers[0][1].apply({ project: 'p1', projectTab: 'money', receipt: 'r1' }));
});
