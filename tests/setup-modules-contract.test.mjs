// Every setup is drawn the same way (docs/architecture/guided-experiences.md, "Editing a setup live"): one ES module
// per setup, loaded through the one loader (the flow `module` block, libraries/flows/blocks/module.js: FLOW_MODULES, or
// a step's `module` path), saying where it is through ctx.place. No setup is drawn by inline code in the player, its own
// loader or a per-setup import line.
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = new URL('../public/libraries/guided-experiences/', import.meta.url);
const stepsDir = new URL('../public/libraries/setup-steps/', import.meta.url);
const player = readFileSync(new URL('guided-setup.js', dir), 'utf8');
// The setups' one loader and list: the flow `module` block (flows phase 2), and its server half's allow list.
const loader = readFileSync(new URL('../public/libraries/flows/blocks/module.js', import.meta.url), 'utf8');
const serverKind = readFileSync(new URL('../public/v1/flows/blocks/module.ts', import.meta.url), 'utf8');
// Libraries a setup module uses, not setups themselves.
const HELPERS = new Set(['guided-experiences.js', 'guided-setup.js', 'guided-announcement.js', 'texting-setup.js', 'supplier-columns.js', 'proposal-setup.js']);
const flowModules = () => {
  const block = loader.slice(loader.indexOf('const FLOW_MODULES = {'), loader.indexOf('};', loader.indexOf('const FLOW_MODULES = {')));
  return [...block.matchAll(/'([a-z-]+)': \{ path: '\.\/([a-z-]+\.js)\?v=[^']+'([^}]*)\}/g)].map(([, id, file, rest]) => ({ id, file, pages: !/pages: false/.test(rest) }));
};

test('the player draws no setup itself: one loader, one list', () => {
  const widgets = [...player.matchAll(/registerWidget\('([a-z-]+)'/g)].map((match) => match[1]);
  assert.deepEqual(widgets, [], 'the player registers no widget by name; every setup is a FLOW_MODULES entry or a step module');
  assert.doesNotMatch(player, /import\(/, 'the player imports no step code: the module block does');
  assert.match(player, /played\.mountStep\(/, 'steps are drawn by the flow player (the module block)');
  assert.doesNotMatch(loader, /import\(new URL\('\.\/[a-z-]+-setup\.js/, 'no per-setup import line');
  assert.ok(flowModules().length >= 14, 'FLOW_MODULES lists the setups');
  // The server's allow list for `legacy_widget` is the same list.
  const ids = [...serverKind.slice(serverKind.indexOf('FLOW_MODULE_IDS = ['), serverKind.indexOf('] as const')).matchAll(/"([a-z-]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...ids].sort(), flowModules().map((entry) => entry.id).sort(), 'v1/flows/blocks/module.ts FLOW_MODULE_IDS matches FLOW_MODULES');
});

test('every setup module says where it is through ctx.place', () => {
  const modules = [
    ...readdirSync(dir).filter((file) => file.endsWith('.js') && !HELPERS.has(file)).map((file) => [file, readFileSync(new URL(file, dir), 'utf8')]),
    ...readdirSync(stepsDir).filter((file) => file.endsWith('.js')).map((file) => [`setup-steps/${file}`, readFileSync(new URL(file, stepsDir), 'utf8')])
  ];
  assert.ok(modules.length >= 12);
  for (const [file, source] of modules) {
    assert.match(source, /export (function mount(Widget)?|default)/, `${file} is a step module`);
    assert.match(source, /ctx\.place\?\.keep\?\.\(/, `${file} keeps its place (ctx.place.keep)`);
  }
  // A module with pages of its own also restores them after a live redraw.
  for (const { id, file, pages } of flowModules()) {
    if (!pages || file === 'operations-setup.js') continue; // Operations' workflow keeps its step on the server.
    assert.match(readFileSync(new URL(file, dir), 'utf8'), /ctx\.place\?\.restored/, `${id} (${file}) reopens where it was`);
  }
});

test('nested steps go through the same loader, never their own import of a step module', () => {
  for (const file of readdirSync(dir).filter((name) => name.endsWith('-setup.js'))) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/new URL\('\.\.\/setup-steps\/[^']+'/g)) {
      assert.match(source, /ctx\.mountStep\(/, `${file} mounts ${match[0]} through ctx.mountStep`);
    }
  }
});

test('a reload reopens a setup where it was: the place is saved with progress and handed back (GP-203)', () => {
  // The player saves what ctx.place.keep returns whenever it changes, and with each step view...
  assert.match(player, /track\('place', \{ step_id: [^}]*place: value \}\)/, 'a page change inside a step is saved as a `place` event');
  // (a copy of a repeated step adds which item it is: flows phase 2, "Repeated steps")
  assert.match(player, /track\('step_view', \{ step_id: step\.id, selections, place: placed(, \.\.\.itemProps\(to\))? \}\)/, 'a step view says where the step starts');
  assert.match(player, /new root\.MutationObserver\(placeSoon\)/, 'what a step draws is watched for a new place');
  // ...and hands it back as ctx.place.restored on the step it was saved for, after a reload too, not only a live redraw.
  assert.match(player, /experience\.progress\?\.place/, 'the saved place is read from progress');
  assert.match(player, /const carried = hot \? hotCarry : resumePlace/, 'a reopened setup gets the saved place as ctx.place.restored');
  // The Communications setup names the business phone's flow in its place and goes back into it.
  const comms = readFileSync(new URL('comms-setup.js', dir), 'utf8');
  assert.match(comms, /phone: phoneFlow\.at\?\.\(\)/, 'comms keeps whether the phone flow is open');
  assert.match(comms, /startPhone\(null, \{ explained: only === 'phone', resume: was\.phone \}\)/, 'comms reopens the phone flow');
});
