// The price book opened at one item with its quantity rule (a template's full view, "Edit in price book"):
// docs/architecture/document-widgets.md, "The full view".
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'https://pricebook.test';
const item = (id, name, tokens, includeWaste = false) => ({ id, name, category: 'accessories', type: 'flashing', unit: 'lf', unitPrice: 2, formulaConfig: { tokens, includeWaste }, formula_config: { tokens, includeWaste } });
const m = (value) => ({ type: 'measurement', value }), op = (value) => ({ type: 'operator', value }), n = (value) => ({ type: 'number', value });

test('one item opens at its rule, is saved only when the rule is whole, and everything else stays', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [], saves = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const book = { items: [item('a', 'Starter', [m('eavesLf')]), item('b', 'Drip edge', [m('eavesLf'), op('+'), m('rakesLf')]), item('c', 'Odd one', [m('somethingNewLf')])] };
    await page.exposeFunction('__save', (catalog) => { saves.push(catalog); });
    await page.route('**/*', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
      if (pathname.endsWith('.json')) return route.fulfill({ json: { items: [] } });
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(`../public${pathname}`, import.meta.url), 'utf8').catch(() => '') });
    });
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((catalog) => {
      let revision = 4;
      window.PlatformAPI = { request: async (path, options) => {
        if (path.endsWith('/settings')) return {};
        if (options?.method === 'PUT') { await window.__save(options.body.catalog); catalog = options.body.catalog; revision += 1; }
        return { pricebook: { catalog, manifest: { id: 'pb', revision } } };
      } };
      window.__APP = { userOrgId: 'org_1' };
    }, book);
    await page.addScriptTag({ url: `${ORIGIN}/libraries/pricebook/firstmate-pricebook.js` });
    await page.evaluate(() => { window.FirstMatePricebook.configure({ organizationId: 'org_1', currentOrganizationId: () => 'org_1', defaultPricebookPath: '/default.json' }); window.FirstMatePricebook.open({ itemId: 'b', quantityRule: true, title: 'Price book', subtitle: 'Drip edge', onClose: () => void window.FirstMatePricebook.flush().then(() => { window.__back = true; }) }); });
    await page.locator('.pb-formula-builder').waitFor();
    await page.waitForTimeout(400);
    if (process.env.RULE_SHOTS) await page.screenshot({ path: `${process.env.RULE_SHOTS}/rule.png` });
    assert.equal(await page.locator('#pbName').inputValue(), 'Drip edge');
    assert.deepEqual(await page.locator('.pb-formula-row [data-token-field]').evaluateAll((all) => all.map((el) => el.value)), ['eavesLf', '+', 'rakesLf']);
    // Half a formula is not saved.
    await page.locator('[data-token-add="operator"]').click();
    assert.ok(await page.locator('.pb-formula-unfinished').isVisible());
    await page.waitForTimeout(700);
    assert.equal(saves.length, 0);
    await page.locator('[data-token-add="number"]').click();
    await page.locator('.pb-formula-row [data-token-index]:last-child input').fill('1.1');
    await page.locator('.pb-formula-row [data-token-index]:last-child input').blur();
    assert.equal(await page.locator('.pb-formula-unfinished').isVisible(), false);
    // Closing at once still saves what was typed, before the template reads the result.
    await page.locator('#pbOverlay #pbClose').click();
    await page.waitForFunction(() => window.__back);
    const saved = saves.at(-1).items, by = (id) => saved.find((entry) => entry.id === id);
    assert.deepEqual(by('b').formula_config.tokens.map((token) => token.value), ['eavesLf', '+', 'rakesLf', '*', '1.1']);
    assert.deepEqual(by('b').formulaConfig.tokens, by('b').formula_config.tokens);
    assert.deepEqual(by('a').formula_config.tokens, [m('eavesLf')]);
    // A measurement this page has no name for is kept as it is.
    await page.evaluate(() => window.FirstMatePricebook.open({ itemId: 'c', quantityRule: true }));
    await page.waitForFunction(() => document.querySelector('#pbName')?.value === 'Odd one');
    assert.equal(await page.locator('.pb-formula-row [data-token-field]').first().inputValue(), 'somethingNewLf');
    // Opened the ordinary way, the item is as it always was.
    await page.evaluate(() => window.FirstMatePricebook.open({}));
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.pb-formula-builder').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
