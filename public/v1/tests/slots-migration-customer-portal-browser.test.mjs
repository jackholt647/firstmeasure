// The project window's Customer Portal head (project.customer_portal.header.end, P43).
// Run: node --import tsx --test tests/slots-migration-customer-portal-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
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

// ---- The project window's Customer Portal head: project.customer_portal.header.end (P43) --------------------------
const PORTAL = {
  slot: 'project.customer_portal.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/customer-portal/project.js');
    const fn = (name) => between(source, `\n  function ${name}(`, '\n  }\n', { includeTo: true });
    return { code: [between(source, '  const escapeHtml = util.escapeHtml', '  const HISTORY_PAGE'), fn('injectStyles'), fn('skeletonHtml'),
      between(source, '  // ---- The Customer Portal head as a slot', "  // The header's preview button is part of the skeleton")].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.customer_portal.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['skeletonHtml', 'injectStyles', 'mountPortalSlot'],
  adopt: 'mountPortalSlot',
  compare: '.cpo-head',
  replaced: 'div',
  states: { no_link: {}, link_ready: { link: true } },
  setup: () => { window.util = {}; window.Portal = {}; window.projectId = () => 'p1'; window.state = {}; },
  draw: ({ spec, panel }) => {
    window.injectStyles();
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.innerHTML = window.skeletonHtml();
    if (spec.link) { const a = root.querySelector('[data-cpo-preview]'); a.setAttribute('href', 'https://example.com/p'); a.removeAttribute('aria-disabled'); }
  }
};
test('Customer Portal head (P43): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(PORTAL); });
test('Customer Portal head (P43): an overlay adds after the Preview link and can hide the sync status', async () => {
  await proveBehaviour(PORTAL, { state: 'link_ready', expected: ['sync', 'preview'], overlay: { added: [ADDED], changes: { sync: { hidden: true } } }, after: ['preview', 'org:help'],
    clicks: [], calls: [], bundle: 'libraries/apps/customer-portal/project.js' });
});
