// GP-596: the price book's assistant is the page's assistant, not a second one. The dock registers as the global
// assistant's dock host (the top bar button opens and folds it, docked or tray), has no head of its own, sits tight in
// its card with a borderless floating fold button, and has a drag bar beside the item card. Guards
// public/libraries/pricebook/pricebook-agent.js, firstmate-pricebook.js and platform-assistant.js's dockToggle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const AGENT = read('pricebook/pricebook-agent.js');
const PRICEBOOK = read('pricebook/firstmate-pricebook.js');
const ASSISTANT = read('platform-assistant/platform-assistant.js');

test('the price book dock is the global assistant\'s host, in the docked and the tray placement', () => {
  assert.match(AGENT, /PlatformAssistant\?\.dock\?\.host\?\.\(dock, \{\s*tray:true,/);
  assert.match(AGENT, /toggle:\(\) => \{ if \(handle\?\.dock\?\.setOpen\) handle\.dock\.setOpen\(!handle\.dock\.isOpen\(\)\);/);
  assert.match(AGENT, /releaseHost\?\.\(\)/);
  assert.match(ASSISTANT, /const trayHost = !dockEnabled\(\) && dockPage\(\) \? dockHostFor\(\) : null;\s*if \(trayHost\?\.tray\) \{ trayHost\.toggle\?\.\(\); return; \}/);
});

test('the dock has no title or icon of its own, and none of the player\'s side padding', () => {
  assert.doesNotMatch(AGENT, /pba-head|pba-mark|pba-about/);
  assert.match(AGENT, /\.pba-chat \.fmaf-ws\[data-side\] \.fma-ws-agent\{padding:0\}/);
  assert.match(AGENT, /\.pba-chat \.fmaf-ws\[data-side\] \.fma-ws-compose\{padding:0\}/);
  assert.match(AGENT, /dockRail:false/);
});

test('the fold button floats borderless over the dock, which has a drag bar and a wider default', () => {
  assert.match(PRICEBOOK, /\.pb-dock-toggle\{position:absolute;[^}]*border:0;/);
  assert.match(PRICEBOOK, /\.pb-stage\.has-dock \.pb-stage-grid\{grid-template-columns:minmax\(320px,1fr\) max\(280px,min\(var\(--pb-dock-w,clamp\(320px,44%,560px\)\)/);
  assert.match(PRICEBOOK, /id="pbDockResizer" role="separator"/);
  assert.match(PRICEBOOK, /const DOCK_WIDTH_KEY = 'fm_pricebook_dock_width';/);
  assert.match(PRICEBOOK, /dock: \{\s*isOpen: \(\) => dockOpen\(container\),\s*setOpen: \(open\) => setDockOpen\(container, open\),/);
});

test('the item list is thinner by default', () => {
  assert.match(PRICEBOOK, /grid-template-columns:var\(--pb-list-w,clamp\(260px,26%,360px\)\) minmax\(0,1fr\)/);
});

test('opened over the item card on a narrow stage, the dock is above the card\'s header; each mount keeps its own options', () => {
  assert.match(PRICEBOOK, /\.pb-stage\.dock-overlay \.pb-dock\{position:absolute;[^}]*z-index:20;/);
  assert.match(PRICEBOOK, /\.pb-editor-header\{position:relative;z-index:8;/);
  assert.match(PRICEBOOK, /container\.__pbOptions = options;/);
  assert.match(PRICEBOOK, /const options = optionsFor\(rootEl\);\s*const element = options\?\.dock;/);
});
