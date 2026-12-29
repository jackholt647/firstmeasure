import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// A document workflow's layouts (GP-746; docs/architecture/flows.md, "Layouts"): `pages` is the stepper as it was, and
// `cards`, `long` and `focus` play the same steps on the shared stage (libraries/flows/stage.js), with the same writes,
// checks, footer options and handle.
// CHROME_PATH=… node --test tests/doc-workflow-layouts-browser.test.mjs
const libraries = new URL('../../libraries/', import.meta.url);
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const audience = ['internal', 'customer'];
const WORKFLOW = { schema_version: 1, name: 'Roof', steps: [
  { id: 'hello', title: 'Start', audience, items: [{ id: 's', kind: 'say', text: 'A few questions.' }, { id: 'n', kind: 'note', text: 'Only for staff.' }] },
  { id: 'home', title: 'The roof', audience, items: [{ id: 'a', kind: 'select', writes: 'outputs.material', label: 'On it now', required: true, options: ['asphalt', 'metal'] }, { id: 'b', kind: 'text', writes: 'outputs.notes', label: 'Notes' }] },
  { id: 'way', title: 'What next', audience, items: [{ id: 'c', kind: 'select', writes: 'outputs.way', label: 'It needs', required: true, options: [{ value: 'new', label: 'A new roof', to: 'scope' }, { value: 'fix', label: 'A repair', to: 'repair' }] }] },
  { id: 'scope', title: 'The scope', next: 'end', audience, items: [{ id: 'd', kind: 'text', writes: 'outputs.scope', label: 'Scope' }] },
  { id: 'repair', title: 'The repair', next: 'end', audience, items: [{ id: 'e', kind: 'text', writes: 'outputs.repair', label: 'Fix what', required: true }] },
  { id: 'end', title: 'Review', audience, items: [{ id: 'f', kind: 'review', label: 'Your answers' }] }
] };

async function mount(browser, layout, options = {}){
  const page = await browser.newPage({ viewport: options.viewport || { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.errors = []; page.on('pageerror', (error) => page.errors.push(error.message)); page.loaded = [];
  await page.route('https://layouts.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/libraries/')) { page.loaded.push(url.pathname); return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(url.pathname.slice('/libraries/'.length), libraries)) }); }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px Arial}</style><div style="height:100vh;display:flex;flex-direction:column"><div id="host" style="flex:1;min-height:0;display:flex"></div><div id="bar"></div></div>' });
  });
  await page.goto('https://layouts.test/');
  for (const file of ['doc-model/firstmate-doc-model.js', 'doc-workflow/firstmate-doc-workflow.js', ...(options.flows ? ['flows/document-plan.js'] : [])]) await page.addScriptTag({ url: `/libraries/${file}` });
  await page.evaluate(({ workflow, options }) => {
    window.writes = []; window.states = []; window.titles = []; window.done = 0;
    window.handle = FMDocWorkflow.mount(document.getElementById('host'), { workflow, audience: options.audience || 'internal', flows: options.flows === true, state: { params: {}, outputs: {}, ...(options.state || {}) }, scope: {},
      onWrite: (path, value) => writes.push([path, value]), onStepState: (state) => states.push(state), onStepTitle: options.titles ? (entry) => titles.push(entry.title) : undefined, onComplete: () => { done += 1; },
      ...(options.host ? { footer: document.getElementById('bar') } : {}), ...(options.preview ? { preview: { resolve: async () => ({}), pinned: true, collapsible: true } } : {}) });
  }, { workflow: { ...(options.workflow || WORKFLOW), ...(layout ? { layout } : {}) }, options });
  await page.waitForSelector('.fmdw-item,.fmdw-empty:not(.fmdw-loading)');
  return page;
}
const next = (page) => page.locator('[data-fmdw-continue]').click();
const cards = (page) => page.evaluate(() => [...document.querySelectorAll('.fms-card')].map((card) => [card.dataset.card, card.dataset.state]));
const way = (page, name) => page.getByRole('radio', { name }).click();
const settle = (page) => page.waitForTimeout(320);
async function run(t, body){ const browser = await launch(); try { await body(browser); } finally { await browser.close(); } }

test('pages: a workflow that names no layout, or `pages`, is the stepper, and loads nothing more', (t) => run(t, async (browser) => {
  for (const layout of ['', 'pages', 'nonsense']) {
    const page = await mount(browser, layout);
    assert.equal(await page.locator('.fms').count(), 0);
    assert.equal(await page.locator('[data-fmdw-step]').count(), 5, 'the step list');
    assert.equal(await page.locator('.fmdw-say').textContent(), 'A few questions.');
    assert.equal(page.loaded.some((file) => /stage|workflow-lines/.test(file)), false);
    await next(page);
    assert.equal(await page.locator('select').count(), 1, 'a drop-down, as ever');
    assert.deepEqual(page.errors, []);
  }
}));

for (const flows of [false, true]) test(`cards: the way behind reads back, the fork decides what is ahead${flows ? ' (decoded flow)' : ''}`, (t) => run(t, async (browser) => {
  const page = await mount(browser, 'cards', { flows });
  assert.deepEqual(await cards(page), [['hello', 'now'], ['home', 'next'], ['way', 'next']], 'nothing past the open fork');
  await next(page);
  await next(page);
  assert.equal(await page.locator('[data-fmdw-foot-note]').textContent(), 'Fill in the highlighted fields to continue.');
  assert.equal(await page.evaluate(() => handle.position().index), 1, 'a required answer holds the step');
  await way(page, 'Metal');
  await page.getByLabel('Notes').fill('Steep');
  await next(page);
  assert.match(await page.locator('[data-card=home]').innerText(), /Metal[\s\S]*Steep/);
  assert.equal(await page.locator('[data-card=home] input').count(), 0, 'what is behind only reads');
  // The only thing asked: picking it goes on, down its own way.
  await way(page, 'A repair'); await settle(page);
  assert.deepEqual(await cards(page), [['hello', 'done'], ['home', 'done'], ['way', 'done'], ['repair', 'now'], ['end', 'next']]);
  // Back by its card, with the answers still in it, then on again to the other way.
  await page.locator('[data-card=way]').click();
  assert.equal(await page.getByRole('radio', { name: 'A repair' }).getAttribute('aria-pressed'), 'true');
  await way(page, 'A new roof'); await settle(page);
  assert.deepEqual((await cards(page)).map(([id]) => id), ['hello', 'home', 'way', 'scope', 'end']);
  await page.getByLabel('Scope', { exact: true }).fill('Full');
  await next(page);
  assert.match(await page.locator('[data-card=end]').innerText(), /Metal[\s\S]*A new roof[\s\S]*Full/, 'the review follows the way taken');
  assert.doesNotMatch(await page.locator('[data-card=end]').innerText(), /Fix what/);
  await next(page);
  assert.equal(await page.evaluate(() => done), 1);
  assert.deepEqual(await page.evaluate(() => states.at(-1).completed_steps.sort()), ['end', 'hello', 'home', 'scope', 'way']);
  assert.deepEqual(await page.evaluate(() => Object.fromEntries(writes)), { 'outputs.material': 'metal', 'outputs.notes': 'Steep', 'outputs.way': 'new', 'outputs.scope': 'Full' });
  assert.deepEqual(page.errors, []);
}));

test('long: every step up to the fork is live on one sheet, and one button finishes', (t) => run(t, async (browser) => {
  const page = await mount(browser, 'long');
  assert.deepEqual((await cards(page)).map(([id]) => id), ['hello', 'home', 'way']);
  await page.getByLabel('Notes').fill('Kept');
  await way(page, 'A new roof');
  await page.waitForSelector('[data-card=end]');
  assert.equal(await page.getByLabel('Notes').inputValue(), 'Kept', 'the steps already there are not drawn again');
  assert.equal(await page.evaluate(() => handle.deliverablesReady()), true);
  await next(page);
  assert.equal(await page.evaluate(() => done), 0, 'the roof question still needs an answer');
  await way(page, 'Asphalt'); await page.waitForTimeout(500);
  assert.match(await page.locator('[data-card=end]').innerText(), /Asphalt/, 'the review follows the answers above it');
  await next(page);
  assert.equal(await page.evaluate(() => done), 1);
  assert.deepEqual(await page.evaluate(() => states.at(-1).completed_steps), ['hello', 'home', 'way', 'scope', 'end']);
  assert.deepEqual(page.errors, []);
}));

test('focus: one question at a time, forwards and back; staff notes never reach a customer', (t) => run(t, async (browser) => {
  const page = await mount(browser, 'focus', { audience: 'customer', titles: true });
  assert.equal(await page.getByText('Only for staff.').count(), 0);
  await next(page);
  assert.equal(await page.getByLabel('Notes').isVisible(), false);
  await next(page);
  assert.equal(await page.getByText('This field is required.').isVisible(), true);
  await way(page, 'Metal'); await settle(page);
  assert.equal(await page.getByLabel('Notes').isVisible(), true, 'picking moves on');
  await page.locator('[data-fmdw-back]').click();
  assert.equal(await page.getByRole('radio', { name: 'Metal' }).getAttribute('aria-pressed'), 'true');
  await next(page); await next(page);
  assert.equal(await page.getByText('It needs').isVisible(), true);
  await page.locator('[data-fmdw-back]').click();
  assert.equal(await page.getByLabel('Notes').isVisible(), true, 'back lands on the last question of the step before');
  assert.deepEqual(await page.evaluate(() => titles), ['Start', 'The roof', 'What next', 'The roof']);
  assert.deepEqual(page.errors, []);
}));

test('the host options and the handle work on the stage', (t) => run(t, async (browser) => {
  const page = await mount(browser, 'cards', { host: true, state: { current_step: 'way', completed_steps: ['hello', 'home'], outputs: { material: 'metal' } } });
  assert.deepEqual((await cards(page)).slice(0, 3), [['hello', 'done'], ['home', 'done'], ['way', 'now']], 'opens where it was left');
  assert.equal(await page.locator('#bar [data-fmdw-continue]').count(), 1, 'the bar is the host\'s');
  assert.equal(await page.evaluate(() => handle.validate()), false);
  await page.evaluate(() => handle.goTo('home'));
  assert.equal(await page.evaluate(() => handle.position().index), 1);
  await page.evaluate(() => handle.refresh({ outputs: { material: 'asphalt' } }));
  assert.equal(await page.getByRole('radio', { name: 'Asphalt' }).getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => handle.destroy());
  assert.equal(await page.locator('.fms, #bar *').count(), 0);
  assert.deepEqual(page.errors, []);
}));

test('on a phone an open preview keeps the buttons in reach, and nothing runs off the side', (t) => run(t, async (browser) => {
  const page = await mount(browser, 'cards', { preview: true, viewport: { width: 390, height: 780 } });
  assert.equal(await page.locator('.fms-foot [data-fmdw-continue]').count(), 1);
  await page.locator('[data-fmdw-preview-fold]').click();
  assert.equal(await page.locator('.fmdw-foot [data-fmdw-continue]').isVisible(), true, 'docked while the preview is open');
  await page.locator('[data-fmdw-preview-fold]').click();
  assert.equal(await page.locator('.fms-foot [data-fmdw-continue]').isVisible(), true);
  assert.equal(await page.evaluate(() => document.querySelector('.fms-view').scrollWidth <= document.querySelector('.fms-view').clientWidth), true);
  assert.deepEqual(page.errors, []);
}));

test('a page that was drawn freely plays what was written on it', (t) => run(t, async (browser) => {
  const workflow = { schema_version: 1, steps: [{ id: 'p', title: 'Drawn', items: [], design: { kind: 'view', root: { children: [
    { id: 't', type: 'text', frame: { x: 0, y: 0, w: 300, h: 20 }, props: { blocks: [{ runs: [{ text: 'Written on the page' }] }] } },
    { id: 'w', type: 'widget', frame: { x: 0, y: 40, w: 300, h: 40 }, props: { widget: 'doc.workflow_field@1', config: { kind: 'text', label: 'Name', writes: 'params.name' } } }] } } }] };
  for (const layout of ['', 'cards']) {
    const page = await mount(browser, layout, { workflow });
    assert.equal(await page.getByText('Written on the page').isVisible(), true, layout || 'pages');
    assert.equal(await page.getByLabel('Name').count(), 1);
    assert.deepEqual(page.errors, []);
  }
}));
