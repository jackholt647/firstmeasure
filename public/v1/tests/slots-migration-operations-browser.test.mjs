// The project window's Operations header (project.operations.header.end, P25).
// Run: node --import tsx --test tests/slots-migration-operations-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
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

// ---- The project window's Operations header: project.operations.header.end (P25) ----------------------------------
// The real header functions from apps/materials/project.js on a page with fixture lists, drawn by the template alone
// ("before": no slot library) and with the slot mounted over its actions row ("after"), at each width and in each state
// its conditions produce: Closeout absent and present, the work order document to generate, or to open, download and
// update, and the done (green) actions.
const OPERATIONS = 'project.operations.header.end';
const operationsFiles = once(async () => {
  const defaults = JSON.parse(await readFile(new URL('./fixtures/slots/project.operations.header.end.json', import.meta.url), 'utf8'));
  const library = JSON.parse(await readFile(new URL('./fixtures/slot-overlays/project.operations.header.end.json', import.meta.url), 'utf8'));
  // The row as it was migrated (before GP-376's More menu): no regenerate item, nothing sent to More. The pixel proof
  // runs on it, so the slot still draws today's row exactly for defaults that put nothing in More.
  const migrated = defaults.items.filter((item) => item.id !== 'regenerate').map(({ presentation, ...item }) => item);
  return { defaults, library, migrated, code: materialsCode(await read('libraries/apps/materials/project.js')) };
});
function materialsCode(materialsSource){
const materialsFn = (name) => {
  const start = materialsSource.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return materialsSource.slice(start, materialsSource.indexOf('\n  }', start + 1) + 4);
};
const materialsSlotSection = (() => {
  const start = materialsSource.indexOf("  // ---- The Operations header's actions as a slot");
  const end = materialsSource.indexOf('  // ---- Operations settings (materials/settings.js');
  assert.ok(start > 0 && end > start, 'the slot section of project.js');
  return materialsSource.slice(start, end);
})();
return [materialsFn('css'), materialsFn('kindActions'), materialsFn('headerTargets'), materialsFn('renderResourceHeader'), materialsFn('renderPhoneTitle'), materialsFn('closeoutButton'), materialsFn('materialsSettingsButton'),
  materialsFn('scheduleJobButton'), materialsFn('workOrderActions'), materialsSlotSection].join('\n');
}
const OPERATIONS_STATES = {
  materials_only: { lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a', name: 'Shingles', quantity: 30 }] }] },
  work_order_to_generate: { lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a' }] }, { id: 'l1', title: 'Crew', resource_type: 'labor', current_items: [{ id: 'b' }, { id: 'c' }] }] },
  work_order_written: { workOrder: { stale: true }, done: { material: true, labor: true }, scheduled: true,
    lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a' }] }, { id: 'l1', title: 'Crew', resource_type: 'labor', current_items: [{ id: 'b' }] }, { id: 'e1', title: 'Dumpster', resource_type: 'equipment', current_items: [{ id: 'd' }] }] }
};
async function mountOperations({ slots, width, state, overlays = {}, migrated = false }){
  const files = await operationsFiles();
  const { context, page, errors, size } = await fixtureContext(width, '<div id="root"></div>', 'html,body{margin:0;background:#f7f8fb}');
  await page.evaluate(({ code, spec, phone, panel }) => {
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    const order = []; window.calls = order;
    Object.assign(window, {
      state: { lists: spec.lists, resourceTypes: [{ id: 'material', name: 'Materials', icon: 'fa-boxes-stacked', color: '#2e90fa' }, { id: 'labor', name: 'Labor', icon: 'fa-helmet-safety', color: '#f79009' }, { id: 'equipment', name: 'Equipment', icon: 'fa-truck-pickup', color: '#7a5af8' }],
        visibleListIds: new Set(spec.lists.map((list) => list.id)), minimizedTypes: new Set(), unitsMode: 'measured' },
      cleanText: (value) => String(value ?? '').trim(),
      escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      money: (value) => '$' + Number(value || 0).toFixed(2), projectProjected: () => 10474, pricesOn: () => true, orderingOn: () => true, schedulingOn: () => true,
      equipmentOn: () => true, equipmentAssignmentOn: () => true, workOrderMerged: () => false, equipmentListed: () => true, renderSetupTabs: () => '',
      resourceCategories: () => window.state.resourceTypes, resourceType: (list) => list?.resource_type || 'material', listItems: (list) => list?.current_items || [],
      resourceTerms: () => ({ icon: 'fa-list' }), headerDone: () => spec.done || {}, jobSchedule: () => ({ done: !!spec.scheduled }),
      workOrdersAvailable: () => true, workOrderWorthy: () => spec.lists.some((list) => list.resource_type === 'labor'), workOrderFor: () => spec.workOrder || null,
      projectId: () => 'p1', syncResourceHeader: () => {}, materialsSettingsOptions: () => ({}), showToast: (title) => order.push(`toast:${title}`),
      FirstMateMaterialsSettings: { sections: () => [{ id: 'pricebook' }], open: () => order.push('settings') },
      addResourceCategory: () => order.push('new_category'), scheduleJob: () => order.push('schedule_job'), openMaterialsSettings: () => order.push('settings'),
      generateWorkOrder: () => order.push('work_order:generate'), openWorkOrder: () => order.push('work_order:open'), downloadWorkOrder: () => order.push('work_order:download'),
      closeoutModule: async () => ({ openCloseout: () => order.push('closeout'), openCloseoutFlow: () => order.push('closeout:flow') }), closeoutHost: () => null,
      selectMaterialList: async () => {}, initializeOrderComposer: () => {}, materialListOrdered: () => false, syncOrderDialog: () => order.push('order_materials'),
      phoneLayout: () => phone, phoneActiveType: () => (phone ? 'material' : ''), laborSendAvailable: () => true, canManageSuppliers: () => true, draftText: (key, fallback) => fallback,
      sendFromHeader: () => order.push('send'), downloadFromHeader: () => order.push('download'), openCalculationsEditor: () => order.push('edit_formulas'), createInlineList: (type) => order.push(`new_sublist:${type}`),
      GENERATE_ICON: 'fa-list-ul mt-gen-icon', NEW_LIST_ICON: 'fa-list mt-new-list-icon', draftProject: () => false, saveDraftProject: async () => true, markGenerateButtonLoading: () => {}, regenerateMaterialListsFromScope: () => order.push('regenerate')
    });
    (0, eval)(`${code}\nObject.assign(window,{renderResourceHeader,mountOperationsSlot,css});`);
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    root.className = `mt-app${phone ? ' mt-phone-lists' : ''}`;
    root.style.width = panel ? `${panel}px` : '';
    root.innerHTML = `<main class="mt-main">${window.renderResourceHeader()}</main>`;
  }, { code: files.code, spec: OPERATIONS_STATES[state], phone: !!size.mobile, panel: size.panelWidth || 0 });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [OPERATIONS]: migrated ? files.migrated : files.defaults.items },
      library: migrated ? {} : { [OPERATIONS]: { added: files.library.added, changes: files.library.changes } }, overlays, version: 'test' });
    await page.evaluate(() => window.mountOperationsSlot(document.getElementById('root')));
  }
  await settle(page);
  return { context, page, errors };
}

test('Operations header (P25): the slot draws the same markup and pixels as the template, at every width and state (defaults as migrated)', async () => {
  const folder = await outFolder(OPERATIONS);
  const report = [];
  for (const state of Object.keys(OPERATIONS_STATES)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountOperations({ slots: false, width, state });
      const after = await mountOperations({ slots: true, width, state, migrated: true });
      try {
        assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
        assert.equal(await after.page.evaluate(() => document.querySelector('.mt-workspace-header > app-slot')?.dataset.slot), OPERATIONS, `${state}/${width}: mounted`);
        assert.equal(await canonical(after.page, '.mt-workspace-header'), await canonical(before.page, '.mt-workspace-header'), `${state}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: '.mt-workspace-header', folder, name: `${state}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});

test('Operations header (P25): items in each state, Closeout by its condition, overlay items before the gear, clicks reach the app', async () => {
  // What is drawn, not the hidden attribute: the header's own button rules set display (GP-376).
  const ids = (page) => page.evaluate(() => [...document.querySelector('app-slot').children].filter((el) => el.getClientRects().length > 0).map((el) => el.dataset.fmSlotItem || (el.matches('.fm-slot-more') ? 'more' : el.tagName)));
  // The menu's entries, each one the topmost thing where it is drawn (not cut off by a header row that scrolls).
  const menu = async (page) => {
    await page.click('[data-slot-more]');
    const entries = await page.$$eval('[data-slot-menuitem]', (els) => els.map((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-slot-menuitem]') === el ? el.dataset.slotMenuitem : `${el.dataset.slotMenuitem} (covered)`; }));
    await page.keyboard.press('Escape');
    return entries;
  };
  // GP-376/GP-399: the row keeps Send, the units toggle, Download (and on a phone New sublist) and the organization's own
  // buttons; everything else (the work order document, Regenerate, Category, Reserve Equipment, Schedule, Edit formulas,
  // Closeout and Settings) is in the More menu.
  // GP-413: the units toggle, New sublist (phone), then Send and Download on the right.
  // GP-574: on a desktop Category and Schedule are in the row again (in More only on a phone-width header).
  const phone = (width) => width === 'phone';
  const rowFor = (width) => [...(phone(width) ? [] : ['new_category']), 'icon_toggles', ...(phone(width) ? ['new_sublist'] : []), 'order_materials', 'download', ...(phone(width) ? [] : ['schedule_job']), 'more'];
  const inMore = (width, ids) => ids.filter((id) => phone(width) || !['new_category', 'schedule_job'].includes(id));
  const expected = {
    materials_only: [rowFor, ['new_category', 'regenerate', 'schedule_job', 'edit_formulas', 'settings']],
    work_order_to_generate: [rowFor, ['new_category', 'regenerate', 'work_order_generate', 'schedule_job', 'edit_formulas', 'closeout', 'settings']],
    work_order_written: [rowFor, ['new_category', 'regenerate', 'work_order_open', 'work_order_download', 'work_order_update', 'reserve_equipment', 'schedule_job', 'edit_formulas', 'closeout', 'settings']]
  };
  for (const [state, [row, more]] of Object.entries(expected)) {
    for (const width of ['desktop', 'phone']) {
      const { context, page, errors } = await mountOperations({ slots: true, width, state });
      try {
        assert.deepEqual(await ids(page), row(width), `${state}/${width}: the row`);
        assert.deepEqual(await menu(page), inMore(width, more), `${state}/${width}: the More menu`);
        assert.equal(await page.locator('app-slot .mt-icon-toggles [data-mt-generate-materials]').count(), 0, `${state}: Regenerate left the units control`);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  }
  const overlays = { [OPERATIONS]: { added: [{ id: 'org:walkthrough', kind: 'button', label: 'Final walkthrough', icon: 'fa-person-walking', action: { type: 'route', route: { url: 'https://example.com/walk' } } }],
    changes: { order_materials: { hidden: true }, closeout: { label: 'Wrap up', presentation: [] }, settings: { priority: 10 }, work_order_generate: { presentation: [] } } } };
  const { context, page, errors } = await mountOperations({ slots: true, width: 'desktop', state: 'work_order_to_generate', overlays });
  try {
    assert.deepEqual(await ids(page), ['new_category', 'icon_toggles', 'work_order_generate', 'download', 'schedule_job', 'closeout', 'org:walkthrough', 'more'], 'added before More; hidden gone; taken out of More: back in the row');
    assert.deepEqual(await menu(page), ['regenerate', 'edit_formulas', 'settings'], 'the gear stays last, in More');
    assert.equal(await page.locator('[data-mt-closeout]').innerText(), 'Wrap up');
    assert.equal(await page.getAttribute('[data-mt-closeout]', 'aria-label'), 'Wrap up');
    for (const selector of ['[data-mt-work-order-generate]', '[data-mt-download]', '[data-mt-closeout]', '[data-mt-new-category]', '[data-mt-schedule-job]']) await page.click(selector);
    for (const entry of ['regenerate', 'edit_formulas', 'settings']) { await page.click('[data-slot-more]'); await page.click(`[data-slot-menuitem="${entry}"]`); }
    await page.waitForTimeout(50);
    assert.deepEqual(await page.evaluate(() => window.calls), ['work_order:generate', 'download', 'closeout:flow', 'new_category', 'schedule_job', 'regenerate', 'edit_formulas', 'settings'], 'each click runs once, through the slot (Closeout plays its flow through the page)');
    const registered = await page.evaluate(() => window.AppSlots.registered());
    const bundle = 'libraries/apps/materials/project.js';
    assert.deepEqual(registeredBy(registered, bundle), declaredBy(bundle));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
