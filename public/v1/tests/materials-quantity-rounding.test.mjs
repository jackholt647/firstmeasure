// GP-420: material amounts show rounded up to a whole unit while the stored measurement keeps its decimals; a package
// count typed in the order view is saved as the measurement that buys exactly that count (here and in the ledger); and a
// list's waste pill rescales only the lines that take the list's waste. Run from the real project.js and pricebook
// functions with their surroundings stubbed.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const project = await readFile(new URL('../../libraries/apps/materials/project.js', import.meta.url), 'utf8');
const pricebook = await readFile(new URL('../../libraries/pricebook/firstmate-pricebook.js', import.meta.url), 'utf8');
function fn(source, name) {
  const start = source.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start + 1) + 4);
}

function context(lists = {}) {
  const ctx = {
    Number, Math, String, Map,
    cleanText: (value) => String(value ?? '').trim(),
    objectValue: (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {},
    state: { pricebookItems: [] },
    listItems: (list) => list?.current_items || [],
    materialListById: (id) => lists[id],
    resourceType: (list) => list?.resource_type || 'material'
  };
  vm.createContext(ctx);
  ['normalizeOrderPackaging', 'orderUnitLabel', 'computeOrderQuantity'].forEach((name) => vm.runInContext(fn(pricebook, name), ctx));
  vm.runInContext('var pricebook = () => ({ computeOrderQuantity });', ctx);
  ['number', 'integerQuantity', 'preciseQuantity', 'variantCatalogItemForLine', 'orderPackagingForLine', 'orderInfoForLine', 'orderFieldsForLine',
    'shownQuantity', 'quantityForOrderCount', 'lineWaste', 'listWastePercent', 'linePatch'].forEach((name) => vm.runInContext(fn(project, name), ctx));
  return ctx;
}

// The ledger's own count (materials/calculus.ts orderQuantity).
const ledgerCount = (quantity, coverage) => quantity === 0 ? 0 : Math.max(1, Math.ceil(quantity / coverage - Math.min(1e-9, Number.EPSILON * Math.max(1, quantity / coverage) * 4)));

test('a measured amount shows rounded up and keeps its decimals', () => {
  const ctx = context();
  assert.equal(ctx.shownQuantity({ quantity: 14.79 }), 15);
  assert.equal(ctx.shownQuantity({ quantity: 189.17 }), 190);
  assert.equal(ctx.shownQuantity({ quantity: 3 }), 3);
  assert.equal(ctx.shownQuantity({ quantity: 2.5 }, 'labor'), 2.5, 'labor hours are not rounded');
  const list = { id: 'roof', current_items: [] };
  const line = { id: 'sh', quantity: 14.79, metadata: { calculus_line_id: 'l1' } };
  assert.equal(ctx.linePatch(list, line, { name: 'Shingles' }).quantity, 14.79, 'an unrelated edit does not round the stored measurement');
});

test('a package count is saved as the measurement that buys exactly that count', () => {
  const ctx = context();
  const thirds = { id: 'sh', quantity: 33.67, unit: 'sq', order_packaging: { order_unit: 'bundle', units_per_package: 1 / 3 }, metadata: { calculus_line_id: 'l1' } };
  const perUnit = { id: 'pb', quantity: 10, unit: 'sq', order_packaging: { order_unit: 'bundle', packages_per_unit: 3 }, metadata: {} };
  const odd = { id: 'iw', quantity: 104.43, unit: 'lf', order_packaging: { order_unit: 'roll', units_per_package: 66.7 }, metadata: { calculus_line_id: 'l2' } };
  for (const line of [thirds, perUnit, odd]) {
    for (let count = 1; count <= 150; count += 1) {
      const quantity = ctx.quantityForOrderCount(line, count);
      assert.equal(ctx.orderInfoForLine(line, quantity).order_quantity, count, `${line.id} ${count} here`);
      const coverage = line.order_packaging.units_per_package || 1 / line.order_packaging.packages_per_unit;
      assert.equal(ledgerCount(quantity, coverage), count, `${line.id} ${count} in the ledger`);
    }
  }
  const quantity = ctx.quantityForOrderCount(thirds, 100);
  assert.equal(ctx.shownQuantity({ quantity }), 34, '100 bundles cover 33.33 squares, shown as 34');
  const patch = ctx.linePatch({ id: 'roof' }, thirds, { quantity }, { exact: true });
  assert.equal(patch.quantity, quantity, 'kept unrounded');
  assert.equal(patch.order_quantity, 100);
  assert.equal(ctx.quantityForOrderCount(thirds, 0), 0);
  assert.equal(ctx.quantityForOrderCount({ id: 'x', quantity: 3, metadata: {} }, 4), null, 'a line with no packaging has no package count');
});

test('a list\'s waste is its roof-waste lines\', and lines with their own waste do not take it', () => {
  const shingles = { id: 'sh', quantity: 33.6, unit: 'sq', metadata: { calculus_line_id: 'l1', explanation: '30 sq + 12% waste (roof waste from hips, valleys and pitch)' } };
  const starter = { id: 'st', quantity: 231, unit: 'lf', metadata: { calculus_line_id: 'l2', explanation: '220 lf + 5% waste' } };
  const vent = { id: 'rv', quantity: 40, unit: 'lf', metadata: { calculus_line_id: 'l3', explanation: '40 lf' } };
  const typed = { id: 'pb', quantity: 3, unit: 'ea', metadata: {} };
  const roof = { id: 'roof', current_items: [starter, vent, shingles, typed], metadata: {} };
  const ctx = context({ roof });
  assert.deepEqual({ ...ctx.lineWaste(shingles) }, { percent: 12, list: true });
  assert.deepEqual({ ...ctx.lineWaste(starter) }, { percent: 5, list: false }, 'a rule\'s own waste stays its own');
  assert.deepEqual({ ...ctx.lineWaste(vent) }, { percent: 0, list: false });
  assert.deepEqual({ ...ctx.lineWaste(typed) }, { percent: null, list: true }, 'a line typed by hand takes the list\'s waste');
  assert.equal(ctx.listWastePercent(roof), 12);
  assert.equal(ctx.listWastePercent({ id: 'empty', current_items: [], metadata: { waste_percent: 7 } }), 7);
  assert.equal(ctx.listWastePercent({ id: 'hand', current_items: [typed], metadata: {} }), 0);
  const recorded = { ...shingles, quantity: 34.5, metadata: { ...shingles.metadata, waste_percent: 15 } };
  assert.deepEqual({ ...ctx.lineWaste(recorded) }, { percent: 15, list: true }, 'a waste chosen on the pill wins over the explanation');
});
