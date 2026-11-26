// GP-294/GP-295: the Operations tab is plain lists built from the measurements. Prices and totals, labor assignment,
// equipment assignment and ordering are drawn only with their flags (materials.prices, materials.labor_assignment,
// materials.equipment_assignment, materials.ordering); an unmeasured project says so in every column instead of offering
// to create a proposal or a scope of work; the work order document says which lists it drives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/apps/${path}`, import.meta.url), 'utf8');
const project = read('materials/project.js');

test('totals, delivery and line prices are drawn only with materials.prices', () => {
  assert.match(project, /\$\{pricesOn\(\)\?`<div class="mt-projected-total"/, 'header projected total');
  assert.match(project, /\$\{!pricesOn\(\)\?'':`<footer class="mt-column-total">/, 'column total');
  assert.match(project, /\$\{!pricesOn\(\)\?'':members\.map\(type=>\(estimate=>estimate\.available\?`<div class="mt-delivery-row/, 'projected delivery row');
  assert.match(project, /\$\{prices \? `<td class="mt-c-total">/, 'line total');
  assert.match(project, /\$\{prices \? `<label class="mt-c-price">/, 'unit price / rate input');
});

test('ordering, labor assignment and equipment assignment follow their flags', () => {
  assert.match(project, /\$\{!orderingOn\(\)\?'':action\('material','data-mt-order-all/, 'Order all');
  assert.match(project, /!pending && orderingOn\(\) \? button\('order'/, 'per-list order button');
  assert.match(project, /function laborAssignmentOn\(\)\{\s*if \(!materialsFlag\('labor_assignment'\)\) return false;/, 'labor assignment');
  assert.match(project, /openFunctions\.length && equipmentOn\(\) && equipmentAssignmentOn\(\)/, 'Fix all picking equipment');
  assert.match(project, /function materialsFlag\(name\)\{[^}]*if \(!flags\?\.current\?\.\(\)\) return false;/, 'unknown flags are off');
});

test('an empty column offers measurements or adding by hand, never a proposal or scope of work', () => {
  assert.doesNotMatch(project, /create-proposal|create-scope|continue-scope/);
  const note = project.slice(project.indexOf('function renderUnmeasuredNote('), project.indexOf('function renderBuildingNote('));
  assert.match(note, /No measurements\. Order Measurements in the panel on the left or/);
  for (const text of ['Add materials manually', 'Add labor items manually', 'Add equipment manually']) assert.ok(note.includes(text), text);
  assert.match(note, /data-mt-add-section=/, 'the buttons are the columns\' own add-line path');
});

test('the lists come from operations.measurements.ensure; the work order column is never minimized by itself', () => {
  assert.match(project, /'operations\.measurements\.ensure'/);
  assert.match(project, /ensureMeasurementLists\(\{ force: true \}\)/, 'Regenerate rebuilds with force');
  assert.match(project, /void settleMeasurementLists\(loadContext\);/, 'run on every load');
  assert.match(project, /onMeasurementsSaved:\(\)=>measurementsSaved\(\)/, 'measurements typed in the rail reload the lists');
  assert.match(project, /function minimizeIdleWorkOrder\(\)\{ return false; \}/);
  assert.match(read('materials/scope-of-work.js'), /state\.options\?\.onMeasurementsSaved\?\.\(form\)/);
});

test('the work order says which lists it drives, in the Docs tab and the Ops Documents rail', () => {
  const docs = read('docs/project.js');
  const source = docs.slice(docs.indexOf('  function drivesText('), docs.indexOf('  const TILE_SUMMARIES = ['));
  const drivesText = new Function('cleanText', `${source}; return drivesText;`)((value) => String(value ?? '').trim());
  assert.equal(drivesText({ metadata: { drives: [
    { kind: 'material_list', resource_type: 'equipment', title: 'Equipment' },
    { kind: 'material_set', resource_type: 'material', title: 'Materials' },
    { kind: 'material_list', resource_type: 'labor', title: 'Labor' }
  ] } }), 'Drives: Materials, Labor, Equipment');
  assert.equal(drivesText({ metadata: {} }), '');
  assert.match(docs, /drivesText\(doc\.__engineDoc\)/, 'a fact on the document tile');
  assert.match(read('materials/rail-media.js'), /id: 'drives_lists'[\s\S]{0,200}visible: \(\{ photo \}\) => !!drivesLabel\(photo\)/, 'an indicator in the rail');
});
