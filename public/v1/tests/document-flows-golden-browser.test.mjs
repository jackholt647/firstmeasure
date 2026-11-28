import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Flows phase 4, the golden comparison (build plan, "Golden comparisons before switching"; decision 18): the same stored
// document workflow, played with platform.flows_documents off (the stepper's own definition) and on (the stepper
// playing the flow decoded by document_workflow@1, through the shim and through the flow player's document_stepper
// style), draws the same: the same step list and titles, the same text on every step, the same writes for the same
// typing, and the same pixels, at 1280×800 and 375×812, for internal, field and customer workflows.
const libraries = new URL('../../libraries/', import.meta.url);
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/document-workflows/${name}`, import.meta.url), 'utf8')).definition;

// A sample across audiences, layouts and conditions.
const SAMPLE = [
  { name: 'wfl_invoice@r4.json', audience: 'internal', params: { account: { bill_options: [{ id: 'deposit', label: 'Deposit' }] }, sales_tax_available: true }, preview: 'pinned' },
  { name: 'wfl_kitchen_selections@r1.json', audience: 'internal' },
  { name: 'wfl_kitchen_selections@r1.json', audience: 'field' },
  { name: 'wfl_kitchen_selections@r1.json', audience: 'customer' },
  { name: 'wfl_same_day_service_field@r1.json', audience: 'field' },
  { name: 'wfl_instant_roofing_options@r1.json', audience: 'customer', params: { customer_choice_count: 2 } },
  { name: 'wfl_roofing_completion_signoff@r1.json', audience: 'customer' },
  { name: 'wfl_change_order@r2.json', audience: 'internal', preview: 'collapsible' },
  // An existing document opens on the same step with the same steps done.
  { name: 'wfl_kitchen_selections@r1.json', audience: 'field', state: { current_step: 'st_review', completed_steps: ['st_prepare', 'st_choose'] }, opens: true }
];
const VIEWPORTS = [{ width: 1280, height: 800 }, { width: 375, height: 812 }];

async function page(browser, viewport){
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce', deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://golden.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(url.pathname.slice('/libraries/'.length), libraries)) });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px Arial}</style><div id="host" style="height:100vh;display:flex"></div>' });
  });
  await page.goto('https://golden.test/');
  for (const file of ['doc-model/firstmate-doc-model.js', 'doc-workflow/firstmate-doc-workflow.js', 'flows/document-plan.js']) await page.addScriptTag({ url: `/libraries/${file}` });
  return { page, errors };
}
/** Mounts the stepper: `off` with the stored definition, `on` through the shim (the switch on). */
async function mount(page, { definition, audience, params = {}, preview, mode, state = {} }){
  await page.evaluate(({ definition, audience, params, preview, mode, state }) => {
    window.writes = [];
    const previewOptions = preview ? { resolve: async () => ({}), ...(preview === 'pinned' ? { pinned: true } : preview === 'collapsible' ? { pinned: true, collapsible: true } : {}) } : null;
    window.handle = FMDocWorkflow.mount(document.getElementById('host'), { workflow: definition, audience, flows: mode === 'on', state: { params, outputs: {}, ...state }, scope: {},
      onWrite: (path, value) => window.writes.push([path, value]), ...(previewOptions ? { preview: previewOptions } : {}) });
  }, { definition, audience, params, preview, mode, state });
  await page.waitForSelector('[data-fmdw-root]');
}
const railIds = (page) => page.evaluate(() => [...document.querySelectorAll('[data-fmdw-step]')].map((button) => [button.dataset.fmdwStep, button.textContent.replace(/\s+/g, ' ').trim()]));
const stepText = (page) => page.evaluate(() => document.querySelector('[data-fmdw-root]').innerText.replace(/\s+/g, ' ').trim());

for (const viewport of VIEWPORTS) test(`flag off and on draw the same document workflows at ${viewport.width}`, async () => {
  const browser = await launch();
  try {
    const off = await page(browser, viewport), on = await page(browser, viewport);
    let shots = 0, wrote = 0;
    for (const sample of SAMPLE) {
      const definition = await fixture(sample.name);
      const where = `${sample.name} ${sample.audience} ${viewport.width}`;
      await mount(off.page, { ...sample, definition, mode: 'off' });
      await mount(on.page, { ...sample, definition, mode: 'on' });
      assert.equal(await off.page.evaluate(() => handle.flow()), null, `${where}: off plays the stored definition`);
      assert.equal(await on.page.evaluate(() => handle.flow()?.metadata?.decoded_from?.key), 'document_workflow', `${where}: on plays the decoded flow`);
      const steps = await railIds(off.page);
      assert.deepEqual(await railIds(on.page), steps, `${where}: the step list`);
      // Where it opens and what is done: the same step, the same steps marked done.
      const opened = (side) => side.page.evaluate(() => ({ position: handle.position(), current: document.querySelector('[data-fmdw-step].current')?.dataset.fmdwStep || '', done: [...document.querySelectorAll('[data-fmdw-step].done')].map((button) => button.dataset.fmdwStep) }));
      const openedOff = await opened(off);
      assert.deepEqual(await opened(on), openedOff, `${where}: opens on the same step with the same steps done`);
      if (sample.opens) assert.deepEqual([openedOff.current, openedOff.done], ['st_review', ['st_prepare', 'st_choose']]);
      if (sample.opens) { await Promise.all([off.page.waitForTimeout(450), on.page.waitForTimeout(450)]); const [a, b] = [await off.page.screenshot(), await on.page.screenshot()]; assert.ok(a.equals(b), `${where}: the same pixels where it opens`); }
      const ids = steps.length ? steps.map(([id]) => id) : [null];
      for (const id of ids) {
        if (id) for (const side of [off, on]) await side.page.evaluate((id) => handle.goTo(id), id);
        for (const side of [off, on]) await side.page.waitForTimeout(450);
        assert.equal(await stepText(on.page), await stepText(off.page), `${where} ${id}: the step's text`);
        const [a, b] = [await off.page.screenshot(), await on.page.screenshot()];
        // SHOTS_DIR: keep both sides of every comparison (the before/after evidence for review).
        if (process.env.SHOTS_DIR) {
          const base = `${process.env.SHOTS_DIR}/${viewport.width}/${sample.name.replace(/\.json$/, '')}-${sample.audience}${sample.opens ? '-reopened' : ''}-${String(id || 'only').replace(/[^A-Za-z0-9_-]/g, '_')}`;
          await mkdir(`${process.env.SHOTS_DIR}/${viewport.width}`, { recursive: true });
          await writeFile(`${base}-off.png`, a); await writeFile(`${base}-on.png`, b);
        }
        assert.ok(a.equals(b), `${where} ${id}: the same pixels`);
        shots += 1;
      }
      // The same typing writes the same paths and values.
      const typed = async (side) => {
        const input = side.page.locator('[data-fmdw-root] input[type=text]:not([readonly]):not([disabled]), [data-fmdw-root] textarea:not([readonly]):not([disabled])').first();
        if (!(await input.count())) return [];
        await input.fill('Golden 42');
        await input.blur();
        await side.page.waitForTimeout(150);
        return side.page.evaluate(() => window.writes);
      };
      if (ids[0]) for (const side of [off, on]) await side.page.evaluate((id) => handle.goTo(id), ids[0]);
      const [writesOn, writesOff] = [await typed(on), await typed(off)];
      assert.deepEqual(writesOn, writesOff, `${where}: the same writes`);
      if (writesOff.length) wrote += 1;
      for (const side of [off, on]) await side.page.evaluate(() => handle.destroy());
    }
    assert.ok(shots >= 12, `compared ${shots} steps`);
    assert.ok(wrote >= 2, `typing wrote in ${wrote} samples`);
    assert.deepEqual(off.errors, []);
    assert.deepEqual(on.errors, []);
  } finally { await browser.close(); }
});

test('the flow player plays a decoded document flow in the document_stepper style, as the stepper draws it', async () => {
  const browser = await launch();
  try {
    const off = await page(browser, { width: 1280, height: 800 }), on = await page(browser, { width: 1280, height: 800 });
    const definition = await fixture('wfl_kitchen_selections@r1.json');
    await mount(off.page, { definition, audience: 'internal', mode: 'off' });
    await on.page.addScriptTag({ url: '/libraries/flows/flow-player.js' });
    await on.page.evaluate(async (definition) => {
      const flow = FirstMateDocumentPlan.decode(definition);
      const hosted = await FirstMateFlows.host({ flow, style: 'document_stepper', surface: 'document', container: document.getElementById('host'),
        frame: { audience: 'internal', state: { params: {}, outputs: {} }, scope: {}, onWrite(){} } });
      window.handle = hosted.frame;
    }, definition);
    await on.page.waitForSelector('[data-fmdw-root]');
    await Promise.all([off.page.waitForTimeout(450), on.page.waitForTimeout(450)]);
    assert.deepEqual(await railIds(on.page), await railIds(off.page));
    assert.equal(await stepText(on.page), await stepText(off.page));
    assert.ok((await off.page.screenshot()).equals(await on.page.screenshot()), 'the same pixels');
    assert.equal(await on.page.evaluate(() => handle.flow()?.style?.id), 'document_stepper');
    assert.deepEqual(on.errors, []);
  } finally { await browser.close(); }
});
