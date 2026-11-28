// The project window's Checklists head (project.checklists.header.end, P44).
// Run: node --import tsx --test tests/slots-migration-checklists-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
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

// ---- The project window's Checklists head: project.checklists.header.end (P44) ------------------------------------
const CHECKLISTS = {
  slot: 'project.checklists.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/checklists/app.js');
    const head = between(source, '<header class="fmcl-head"><div class="fmcl-head-title"><i class="fas fa-list-check">', '</div></header>', { includeTo: true });
    return { code: [between(source, '  const css = `', '\n  `;', { includeTo: true }), `const headHtml = (lists) => \`${head}\`;`,
      between(source, '    // ---- The Checklists head as a slot', '    const bind = () => {')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.checklists.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['css', 'headHtml', 'mountChecklistsSlot'],
  adopt: 'mountChecklistsSlot',
  compare: '.fmcl-head',
  replaced: 'div',
  states: { manager: { manage: true }, manager_departments: { manage: true, departments: true }, member: { manage: false } },
  setup: ({ spec }) => {
    const data = { management: spec.manage, department_context: spec.departments ? { show_selector: true, department_label: 'Department', departments_label: 'departments', departments: [{ id: 'roof', label: 'Roofing' }, { id: 'gut', label: 'Gutters' }] } : null };
    Object.assign(window, { data, departmentId: '', arr: (value) => Array.isArray(value) ? value : [], esc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      canManageDefaults: () => spec.manage, root: document.getElementById('root'),
      openSettings: () => window.calls.push('settings'), createBlankChecklist: async (voice) => window.calls.push(voice ? 'new_audio' : 'new') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css; document.head.appendChild(style);
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.innerHTML = `<div class="fmcl-shell"><div class="fmcl-page">${window.headHtml([{ id: 'a' }, { id: 'b' }])}</div></div>`;
  }
};
test('Checklists head (P44): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(CHECKLISTS); });
test('Checklists head (P44): the gear stays first; an overlay adds at the end and relabels; clicks reach the app', async () => {
  await proveBehaviour(CHECKLISTS, { state: 'manager', expected: ['settings', 'new_checklist', 'new_audio'],
    overlay: { added: [ADDED], changes: { new_audio: { hidden: true }, settings: { priority: 950 } } }, after: ['settings', 'new_checklist', 'org:help'],
    clicks: ['[data-fmcl-settings-open]', '[data-fmcl-new-toggle]'], calls: ['settings', 'new'], bundle: 'libraries/apps/checklists/app.js' });
});
