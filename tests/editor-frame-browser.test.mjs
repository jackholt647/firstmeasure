// The frame every visual editor sits in (public/libraries/editor-frame): its row at every width, its words, a save that
// tries again by itself, the menu that closes the way it opened, and the kind of editor read as data.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const code = await readFile(new URL('../public/libraries/editor-frame/editor-frame.js', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
after(() => browser.close());

async function open(width, run, motion = 'reduce') {
  const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: motion }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => new URL(route.request().url()).pathname === '/v1/config-library/read/editor_kind'
    ? route.fulfill({ json: { entries: [{ id: 'theme', data: { title: 'Theme', icon: 'fa-palette', flow: 'theme_edit', palette: { desktop: 'left' } } }] } })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="host"></div>' }));
  await page.goto('http://fm.test/');
  await page.addScriptTag({ content: code });
  await page.evaluate(() => {
    const EF = window.FirstMateEditorFrame, listeners = new Set();
    window.now = { id: 'saved' }; window.ran = [];
    window.source = { name: 'Roof proposal', rename: async (name) => { if (name === 'Taken') throw new Error('That name is taken'); window.source.name = name; }, state: () => window.now, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, settle: (mine) => window.ran.push(mine ? 'mine' : 'theirs'), retry: () => window.ran.push('retry') };
    window.say = (state) => { window.now = state; for (const fn of listeners) fn(); };
    const back = document.createElement('button'); back.className = 'efr-btn is-icon'; back.dataset.editorBack = '';
    window.head = EF.head({ start: back, source: window.source, icon: 'fa-file', menu: () => [{ label: 'Discard', icon: 'fa-rotate-left', run: () => window.ran.push('discard') }], actions: () => [
      { id: 'setup', label: 'Setup', icon: 'fa-sliders', run: () => window.ran.push('setup') }, { id: 'publish', label: 'Publish', icon: 'fa-rocket', primary: true, disabled: window.now.id === 'saving', run: () => window.ran.push('publish') }] });
    window.head.row(document.querySelector('#host'), { modes: [{ id: 'a', label: 'Edit', icon: 'fa-pen' }, { id: 'b', label: 'Preview', icon: 'fa-eye' }], mode: () => 'a' });
  });
  try { await run(page); assert.deepEqual(errors, []); } finally { await page.close(); }
}
const ran = (page) => page.evaluate(() => window.ran);

// A phone without the assistant has the name over the tools.
for (const width of [1440, 1024, 768, 390, 320]) test(`one row that fits at ${width}`, () => open(width, async (page) => {
  const row = await page.evaluate(() => { const box = document.querySelector('.efr-row').getBoundingClientRect(); return { wide: document.documentElement.scrollWidth, high: box.height, out: [...document.querySelectorAll('.efr-row button')].filter((el) => el.offsetWidth && el.getBoundingClientRect().right > innerWidth + 1).length }; });
  assert.ok(row.wide <= width, `${row.wide} wide`); assert.ok(row.high < (width < 600 ? 100 : 60), `${row.high} high`); assert.equal(row.out, 0);
  assert.ok(await page.locator('[data-editor-back]').isVisible(), 'the way back');
  assert.ok(await page.locator('[data-editor-action=publish]').isVisible() || await page.locator('.is-more').isVisible(), 'publishing is always reachable');
}));

test('the name, the words and what can be done about them', () => open(1280, async (page) => {
  const state = page.locator('[data-editor-state]');
  await page.fill('[data-editor-name]', 'New name'); await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.source.name), 'New name');
  await page.fill('[data-editor-name]', 'Taken'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-editor-name]').value === 'New name');
  await page.evaluate(() => window.say({ id: 'saving' }));
  assert.match(await state.textContent(), /Saving/); assert.ok(await page.locator('[data-editor-action=publish]').isDisabled());
  await page.evaluate(() => window.say({ id: 'retrying' })); await page.click('[data-efr=retry]');
  await page.evaluate(() => window.say({ id: 'conflict' })); await page.click('[data-efr=mine]'); await page.click('[data-efr=theirs]');
  await page.evaluate(() => window.say({ id: 'published', version: 3 }));
  assert.equal(await page.locator('[data-efr]').count(), 0); await page.click('[data-editor-action=publish]');
  assert.deepEqual(await ran(page), ['retry', 'mine', 'theirs', 'publish']);
}));

test('the menu opens and closes with the same movement, and Escape gives the button back', () => open(1280, async (page) => {
  await page.click('.is-more'); await page.locator('.efr-pop.is-open').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.efr-pop:not(.is-open)').count(), 1, 'it is still there while it closes');
  await page.waitForFunction(() => !document.querySelector('.efr-pop'));
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('is-more')));
  await page.click('.is-more'); await page.locator('.efr-pop.is-open').getByText('Discard').click();
  assert.deepEqual(await ran(page), ['discard']);
}, 'no-preference'));

test('a save that could not reach the server tries again; a refusal does not', () => open(1280, async (page) => {
  const result = await page.evaluate(async () => {
    const states = [], answers = [Object.assign(new Error('offline')), null, Object.assign(new Error('no'), { status: 422 })];
    const saver = window.FirstMateEditorFrame.saver({ after: 10, onState: (id) => states.push(id), save: async () => { const error = answers.shift(); if (error) throw error; } });
    const until = async (id) => { while (saver.state !== id) await new Promise((done) => setTimeout(done, 10)); };
    saver.touch(); await until('retrying'); window.dispatchEvent(new Event('online')); await until('saved');
    saver.touch(); await until('error'); await saver.destroy();
    return states;
  });
  assert.deepEqual(result, ['unsaved', 'saving', 'retrying', 'saving', 'saved', 'unsaved', 'saving', 'error', 'saving', 'saved']);
}));

test('what an editor is comes from the config library', () => open(1280, async (page) => {
  const found = await page.evaluate(async () => { const EF = window.FirstMateEditorFrame; return { kind: await EF.kind('theme'), left: EF.palette('theme'), other: EF.palette('document'), none: await EF.kind('nothing') }; });
  assert.equal(found.kind.icon, 'fa-palette'); assert.equal(found.left, 'left'); assert.equal(found.other, 'right'); assert.deepEqual(found.none, { id: 'nothing' });
}));
