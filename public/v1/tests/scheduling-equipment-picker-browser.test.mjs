import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { editorPieces, schedulingCode as source, schedulingCss as css } from './helpers/scheduling-source.mjs';

test('equipment picker requires confirmation for down units and supports keyboard dismissal', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.setContent('<main id="app" class="dash-event-popover" style="width:372px"></main><button id="outside">Outside</button>');
    page.on('pageerror', (error) => console.log('page:', error.message)); await page.addStyleTag({ content: css + '.fas{display:inline-block;width:12px;height:12px}#outside{position:fixed;right:0;bottom:0}' });
    await page.evaluate(() => {
      window.clean = value => String(value || '').trim();
      window.escapeHtml = value => String(value || '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
      window.equipmentSchedulingOn = () => true;
      window.isMaterialEvent = () => false;
      window.eventTypeId = () => '';
      window.T = (key, text, values = {}) => text.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
      window.allEvents = [];
      window.equipmentUnits = [{id:'ready',name:'Truck One',type_id:'truck',status:'available'}, {id:'down',name:'Truck Two',type_id:'truck',status:'down'}];
      window.equipmentTypes = [{id:'truck',name:'Pickup truck',icon:'fa-truck'}];
      window.draft = {id:'event',resource_refs:[]};
      window.equipmentIconClass = (unit, type) => type?.icon || 'fa-truck';
      window.equipmentTypeLabel = (unit, type) => type?.name || '';
      window.eventEquipRefs = event => event.resource_refs;
      window.equipmentUnitConflict = () => false;
      window.eventEditorContext = () => ({event: draft});
      window.patches = [];
      window.applyEditorPatch = patch => { patches.push(patch); Object.assign(draft,patch); };
      window.eventStart = window.eventEnd = () => new Date('2026-09-28T12:00:00Z');
      window.editorAnchorFor = () => null;
      // Down-unit details read the company's conflict mode and any known
      // maintenance windows; unknown mode keeps the "Assign anyway" confirm.
      window.floatingEvents = [];
      window.equipmentConflictMode = '';
      window.isEquipmentWindowEvent = () => false;
      window.eventKind = () => '';
      window.floatingEventIsDisposableDraft = () => false;
    });
    await page.addScriptTag({content: editorPieces + '\n' + source.slice(source.indexOf('  function equipmentUnitDown('), source.indexOf('  function closeEventDraftPopover(')) + '\nwindow.renderEventDraftPopover = () => { const app=document.querySelector("#app"); app.innerHTML=eventEquipmentSectionHtml({},draft,{}); bindEventEquipmentSection(app,draft); }; renderEventDraftPopover();'});
    const open = () => page.locator('summary').click();
    // An empty Equipment row is one line; what it needs waits behind its fold.
    assert.ok(await page.evaluate(() => document.querySelector('[data-event-equipment]').offsetHeight) <= 60, String(await page.evaluate(() => document.querySelector('[data-event-equipment]').offsetHeight)));
    assert.equal(await page.locator('[data-event-equipment-require-type]').isVisible(), false);
    assert.equal(await page.locator('[data-ev-fold="equipment"]').getAttribute('aria-expanded'), 'false');
    await page.evaluate(() => { editorOpen.folds.add('equipment'); renderEventDraftPopover(); });
    assert.equal(await page.locator('[data-ev-fold="equipment"][aria-expanded="true"]').count(), 1);
    assert.equal(await page.locator('[data-event-equipment-require-type]').isVisible(), true);
    await page.evaluate(() => { editorOpen.folds.clear(); renderEventDraftPopover(); });
    await open();
    assert.equal(await page.locator('[data-event-equipment-add="ready"] small').textContent(), 'Pickup truck');
    assert.equal(await page.locator('[data-event-equipment-add="ready"] .fa-truck').count(), 1);
    assert.equal(await page.locator('[data-event-equipment-add="down"] strong').evaluate(el => getComputedStyle(el).textDecorationLine), 'line-through');
    await page.locator('[data-event-equipment-add="down"]').click();
    assert.equal(await page.evaluate(() => patches.length), 0);
    assert.equal(await page.locator('[data-equipment-warning]').isVisible(), true);
    await page.locator('[data-equipment-cancel]').click();
    assert.equal(await page.evaluate(() => patches.length), 0);
    await page.locator('[data-event-equipment-add="down"]').click();
    await page.locator('[data-equipment-confirm]').click();
    await page.locator('.dash-ev-chip.is-down').waitFor();
    assert.equal(await page.evaluate(() => draft.resource_refs[0].id), 'down');
    await open();
    await page.locator('[data-event-equipment-add="ready"]').click();
    await page.waitForFunction(() => draft.resource_refs.length === 2);
    assert.equal(await page.evaluate(() => patches.length), 2);
    await page.locator('[data-event-equipment-remove="ready"]').click();
    await page.locator('summary').waitFor();
    await open();
    await page.locator('[data-event-equipment-add="ready"]').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('details').getAttribute('open'), null);
  } finally { await browser.close(); }
});
