// The project window's Comms head (project.comms.header, P42).
// Run: node --import tsx --test tests/slots-migration-comms-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { SLOT_HANDLERS } from '../platform/slots/handlers.ts';
import { compareImages } from '../../../tools/slots/compare-screenshots.mjs';
import { ADDED, LIBRARY_BUNDLE, MOBILE_UA, WIDTHS, appCode, appFiles, between, browser, canonical, compareShots, declaredBy, fixture, fixtureContext, keep, libraries, mountTemplateApp, once, outFolder, proveBehaviour, provePixels, publicDir, read, registeredBy, repo, routeFixturePage, settle, slotIds, useBrowser } from './helpers/slots-migration.mjs';

useBrowser();

// ---- The project window's Comms head: project.comms.header (P42) --------------------------------------------------
const COMMS = {
  slot: 'project.comms.header',
  files: once(async () => {
    const source = await read('libraries/apps/comms/project.js');
    const fn = (name) => between(source, `\n  function ${name}(`, '\n  }\n', { includeTo: true });
    return { code: [fn('css'), fn('panelHtml'), between(source, '  function openCommsSettings(){', '  function visibleTabs(){')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.comms.header.json', import.meta.url), 'utf8')) };
  }),
  exports: ['panelHtml', 'mountCommsSlot'],
  adopt: 'mountCommsSlot',
  compare: '.fmco-head',
  replaced: 'div',
  states: { send_hidden: { send: false }, send_shown: { send: true } },
  setup: () => {
    window.util = {};
    window.state = {};
    Object.assign(window, { mountedProjectId: () => 'p1', renderLeft: () => {},
      // GP-623: the gear opens the shared settings window.
      AppChrome: { settingsModal: () => { window.calls.push('settings'); return { body: document.createElement('div'), close() {} }; } } });
  },
  draw: ({ spec, panel }) => {
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.style.height = '120px';
    root.innerHTML = window.panelHtml();
    window.state.panelRoot = root;
    root.querySelector('[data-comms-root]').removeAttribute('data-co-pending');
    root.querySelector('[data-co-tabs]').innerHTML = ['Calls', 'Texts', 'Email', 'Notes'].map((label, i) => `<button type="button" class="fmco-tab${i ? '' : ' active'}" data-co-tab="t${i}"><i class="fa-solid fa-comment"></i>${label}</button>`).join('');
    if (spec.send) root.querySelector('[data-co-send]').hidden = false;
  }
};
test('Comms head (P42): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(COMMS); });
test('Comms head (P42): an overlay adds before the gear and hides; the gear\'s click reaches the app', async () => {
  await proveBehaviour(COMMS, { state: 'send_shown', expected: ['icon', 'channels', 'spacer', 'send', 'search', 'settings'],
    overlay: { added: [ADDED], changes: { search: { hidden: true } } }, after: ['icon', 'channels', 'spacer', 'send', 'org:help', 'settings'],
    clicks: ['[data-co-settings]'], calls: ['settings'], bundle: 'libraries/apps/comms/project.js' });
});
