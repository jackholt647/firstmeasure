// Settings › Suppliers and the supplier carousel (GP-246). Run with CHROME_PATH set.
// - Settings › Pricebook › Suppliers (settings/pricebook.js, in Operations' settings too) lists them; one of them is the
//   supplier editor alone, with Products and costs, Ordering and delivery, Details.
// - Products are added from the price book or as new price book items, and a price sheet is read, reviewed and applied.
// - The carousel shows the neighbours peeking in when there are more suppliers than fit, and pressing one brings it in.
// - The supplier setup has the same steps as Settings, each drawn by supplier-setup.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const EDITOR = read('apps/settings/suppliers.js');
const COLUMNS = read('guided-experiences/supplier-columns.js');

test('the Suppliers tab mounts only the supplier editor, and the setup steps are supplier-setup.js', () => {
  const page = read('apps/settings/pricebook.js');
  assert.match(page, /FirstMateSupplierSettings\.mount\(view\.querySelector\('\[data-supplier\]'\),/);
  assert.doesNotMatch(page, /FirstMateSupplierTools|gxsc/, 'no carousel above the editor');
  assert.doesNotMatch(COLUMNS, /FirstMateSupplierTools/);
  const player = read('flows/blocks/module.js');
  for (const id of ['supplier-pick', 'supplier-products', 'supplier-ordering']) assert.match(player, new RegExp(`'${id}': \\{ path: '\\./supplier-setup\\.js\\?v=`));
  const setup = read('guided-experiences/supplier-setup.js');
  assert.match(setup, /layout: 'setup', supplierIds: ids, tabs,/, 'the setup shows Settings’ own editor');
  assert.match(setup, /'suppliers\.supplier\.save'/, 'a picked supplier is saved through the published writer');
});

const FIXTURE = `
  const items = [
    { id: 'hdz', name: 'GAF Timberline HDZ', category: 'shingle_roofs', type: 'Shingle Roofs', unit: 'bundle', internalCost: 41 },
    { id: 'ridge', name: 'GAF Seal-A-Ridge', category: 'accessories', type: 'Accessories', unit: 'bundle', internalCost: 0 },
    { id: 'drip', name: 'Drip edge', category: 'flashing', type: 'Flashing', unit: 'ea', internalCost: 9 }
  ];
  window.FirstMatePricebook = { getState: () => ({ items: JSON.parse(JSON.stringify(items)) }), loadState: async () => {},
    importItems: (list) => { for (const item of list) { const at = items.findIndex((row) => row.id === item.id); const next = { ...item, internalCost: item.internal_cost ?? item.internalCost, type: item.type || 'Miscellaneous' }; if (at >= 0) items[at] = next; else items.push(next); } } };
  const suppliers = [
    { id: 's1', name: 'ABC Supply', logo: '', order_email: '', phone: '', address: '', delivery_fee: null, offerings: [], locations: [], revision: 1 },
    { id: 's2', name: 'SRS Distribution', logo: '', order_email: 'orders@srs.example', phone: '', address: '', delivery_fee: { amount_cents: 7500, free_above_cents: 150000 }, offerings: [{ item_id: 'hdz', sku: '1044', price_cents: 3900 }], locations: [], revision: 3 }
  ];
  window.saves = []; window.sheets = [];
  window.MaterialsAPI = { suppliers: {
    list: async () => ({ suppliers: JSON.parse(JSON.stringify(suppliers)) }),
    save: async (org, id, body) => { saves.push({ id, ...body }); const row = suppliers.find((entry) => entry.id === id); Object.assign(row, body, { revision: row.revision + 1 }); return { supplier: JSON.parse(JSON.stringify(row)) }; },
    create: async (org, body) => { const row = { id: 's' + (suppliers.length + 1), logo: '', order_email: '', phone: '', address: '', delivery_fee: null, offerings: [], locations: [], revision: 1, ...body }; suppliers.push(row); return { supplier: row }; },
    readPriceSheet: async (org, id, body) => { sheets.push(body); return { sheet: { warnings: [], rows: [
      { name: 'Timberline HDZ Charcoal', sku: '10442', unit: 'BDL', price_cents: 3850, item_id: 'hdz', confidence: 0.95, note: '' },
      { name: 'Pipe boot 3in', sku: 'PB3', unit: 'EA', price_cents: 899, item_id: '', confidence: 0, note: '' }
    ] } }; }
  } };
`;

test('the supplier editor: list, one supplier with tabs, adding products and a reviewed price sheet', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    await page.setContent(`<!doctype html><body><div id="host" style="height:760px"></div><script>${FIXTURE}</script><script>${EDITOR}</script><script>window.handle = FirstMateSupplierSettings.mount(document.getElementById('host'), { orgId: 'org_1', selectedId: 's1', onStatus: (state, error) => { window.said = [state, error]; }, onGone: () => { window.gone = true; } });</script></body>`);
    await page.waitForSelector('.sup-tab');
    assert.deepEqual(await page.$$eval('.sup-tab', (tabs) => tabs.map((tab) => tab.dataset.supTab)), ['products', 'ordering', 'details']);
    assert.match(await page.textContent('.sup-body'), /No products yet/, 'a supplier with nothing says so, with ways to add');

    // From the price book, then a new price book item.
    await page.click('.sup-state [data-sup-addopen]');
    await page.fill('[data-sup-addsearch]', 'ridge');
    await page.click('[data-sup-carry="ridge"]');
    await page.fill('[data-sup-item="ridge"] [data-sup-price]', '61');
    await page.fill('[data-sup-newitem] [name=name]', 'Pipe boot 4in');
    await page.fill('[data-sup-newitem] [name=cost]', '9.99');
    await page.click('[data-sup-newitem] button[type=submit]');
    await page.evaluate(() => window.handle.flush());
    const offerings = await page.evaluate(() => saves.at(-1).offerings);
    assert.deepEqual(offerings.find((row) => row.item_id === 'ridge'), { item_id: 'ridge', sku: '', price_cents: 6100 });
    const added = offerings.find((row) => row.item_id.startsWith('sup_pipe_boot_4in_'));
    assert.equal(added?.price_cents, 999, 'a new item is carried at its cost');
    assert.ok(await page.evaluate((id) => FirstMatePricebook.getState().items.some((item) => item.id === id && item.internalCost === 9.99), added.item_id), 'and is in the price book with that base cost');

    // A price sheet: read, every row reviewed, then applied.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.sup-tools [data-sup-sheet]')]);
    await chooser.setFiles({ name: 'abc.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Description,UOM,Price\n10442,Timberline HDZ Charcoal,BDL,38.50\n') });
    await page.waitForSelector('[data-sup-reviewapply]');
    assert.equal((await page.evaluate(() => sheets[0].file)).text.split('\n')[0], 'Item,Description,UOM,Price', 'a CSV is sent as text');
    assert.deepEqual(await page.$$eval('[data-sup-ruse]', (selects) => selects.map((select) => select.value)), ['hdz', 'new']);
    assert.doesNotMatch(await page.textContent('.sup-review'), /The sheet prices per/, 'BDL and bundle are the same unit');
    assert.equal(await page.textContent('[data-sup-reviewapply]'), 'Apply 2');
    await page.click('[data-sup-reviewapply]');
    await page.evaluate(() => window.handle.flush());
    const after = await page.evaluate(() => saves.at(-1).offerings);
    assert.deepEqual(after.find((row) => row.item_id === 'hdz'), { item_id: 'hdz', sku: '10442', price_cents: 3850 });
    assert.ok(after.some((row) => row.item_id.startsWith('sup_pipe_boot_3in_') && row.price_cents === 899), 'an unmatched row became a new price book item');
    assert.match(await page.textContent('[data-sup-cheaper]'), /lower than/, 'a cost below the base cost is offered as the new base cost');

    // Ordering and delivery saves by itself; an order email that is not one is not saved.
    await page.click('[data-sup-tab="ordering"]');
    await page.fill('[data-sup-field="order_email"]', 'orders@abc');
    await page.evaluate(() => window.handle.flush());
    assert.match((await page.evaluate(() => window.said)).join(' '), /isn’t an email address/, 'the page around it says why');
    await page.fill('[data-sup-field="order_email"]', 'orders@abc.example');
    await page.fill('[data-sup-field="fee"]', '75');
    await page.evaluate(() => window.handle.flush());
    assert.deepEqual(await page.evaluate(() => { const last = saves.at(-1); return [last.order_email, last.delivery_fee]; }), ['orders@abc.example', { amount_cents: 7500, free_above_cents: null }]);

    // Removing asks first, and waits for the answer.
    await page.evaluate(() => { window.MaterialsAPI.suppliers.archive = async (org, id) => { window.archived = id; }; window.confirm = async () => window.answer; window.answer = false; });
    await page.click('[data-sup-tab="details"]');
    await page.click('[data-sup-delete]');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.archived), undefined);
    await page.evaluate(() => { window.answer = true; });
    await page.click('[data-sup-delete]');
    await page.waitForFunction(() => window.archived === 's1' && window.gone);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the carousel: neighbours peek in when there are more suppliers than fit, and pressing one brings it in', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1160, height: 600 } });
    await page.setContent(`<!doctype html><body style="margin:0"><div id="c" style="height:500px;width:1100px;margin:30px"></div><script>${COLUMNS}</script><script>
      const items = [{ id: 'a', name: 'Timberline HDZ', unit: 'sq', price: 120, group: 'GAF' }];
      window.cols = FirstMateSupplierColumns.mount(document.getElementById('c'), { items, suppliers: ['ABC Supply', 'SRS', 'Beacon', 'Home Depot', 'Lowe’s'].map((name, i) => ({ key: 'k' + i, name, item_ids: ['a'], prices: {} })) });
    </script></body>`);
    await page.waitForTimeout(200);
    const peeks = () => page.$$eval('.gxsc-col', (cols) => cols.map((col) => col.dataset.peek));
    assert.equal(await page.getAttribute('#c', 'data-overflow'), 'true');
    assert.deepEqual(await peeks(), ['false', 'false', 'true', 'true', 'true']);
    assert.equal(await page.textContent('.gxsc-arrow[data-dir=next] b'), '+3');
    const third = await page.$eval('.gxsc-col[data-supplier=k2]', (col) => { const box = col.getBoundingClientRect(); return { x: box.left + 20, visible: box.left < window.innerWidth }; });
    assert.ok(third.visible, 'the next supplier shows at the edge');
    await page.mouse.click(Math.min(third.x, 1100), 300);
    await page.waitForTimeout(800);
    assert.equal(await page.$eval('.gxsc-col[data-supplier=k2]', (col) => col.dataset.peek), 'false', 'pressing it brought it into view');
    assert.equal(await page.$eval('.gxsc-col[data-supplier=k2] input', (input) => input.checked), true, 'without ticking anything in it');
    // Two suppliers fit: nothing peeks or scrolls.
    await page.evaluate(() => window.cols.update(window.cols.suppliers().slice(0, 2)));
    assert.equal(await page.getAttribute('#c', 'data-overflow'), 'false');
    assert.equal(await page.$eval('.gxsc-viewport', (viewport) => viewport.scrollWidth - viewport.clientWidth), 0);
  } finally { await browser.close(); }
});
