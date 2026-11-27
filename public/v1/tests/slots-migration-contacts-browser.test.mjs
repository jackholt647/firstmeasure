// My Contacts' list header (contacts.header.end).
// Run: node --import tsx --test tests/slots-migration-contacts-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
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

// ---- My Contacts' list header: contacts.header.end ----------------------------------------------------------------
const CONTACTS = {
  slot: 'contacts.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/contacts/app.js');
    const top = between(source, '<header class="ct-top" data-app-header>', '</header>', { includeTo: true });
    // The tab's styles are a `const css` inside its mount; the harness gets them as a function.
    const css = `function css(){\n${between(source, '    const css = `', '\n    `;', { includeTo: true })}\nreturn css;\n}`;
    return { code: [css, `const topHtml = () => \`${top}\`;`, between(source, "  // ---- My Contacts' list header as a slot", '  function mountSettings(host, tabsHost){')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/contacts.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['css', 'topHtml', 'mountContactsSlot'],
  adopt: 'mountContactsSlot',
  compare: '.ct-top',
  replaced: 'div',
  states: { tiles: { view: 'tiles' }, list: { view: 'list' } },
  setup: ({ spec }) => {
    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    window.state = { view: spec.view, sort: 'name', projects: [{}, {}, {}], root: null, typeHidden: new Set() };
    Object.assign(window, { escapeHtml, visibleCount: 12, sortedContacts: () => new Array(12), ContactTypes: () => null, sharingView: () => null, TYPE_LIST: 'contacts', typeCatalog: () => [], typeCounts: () => new Map(),
      setWorkspace: (name) => window.calls.push(`workspace:${name}`), newContact: () => window.calls.push('new_contact') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    window.state.root = root;
    root.innerHTML = `<div class="ct-shell">${window.topHtml()}<main class="ct-body"></main></div>`;
  }
};
test("My Contacts' header: the slot draws the same markup and pixels as the template, at every width and state", async () => { await provePixels(CONTACTS); });
test("My Contacts' header: an overlay adds at the end and relabels; Import and New contact reach the app", async () => {
  await proveBehaviour(CONTACTS, { state: 'tiles', expected: ['count', 'views', 'import', 'manage_view', 'new_contact'],
    overlay: { added: [ADDED], changes: { import: { label: 'Bring in contacts' } } }, after: ['count', 'views', 'import', 'manage_view', 'new_contact', 'org:help'],
    clicks: ['[data-ct-open-import]', '[data-ct-new-contact]'], calls: ['workspace:import', 'new_contact'], bundle: 'libraries/apps/contacts/app.js' });
});
