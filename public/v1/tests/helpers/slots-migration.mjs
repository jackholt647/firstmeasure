// Shared by the slot migration tests (tests/slots-migration-*-browser.test.mjs; docs/architecture/slots.md, "The
// migration recipe", step 7). Each test file proves one migrated slot: the real app drawn in a stub page twice, by its
// own markup (no AppSlots) and through AppSlots with the slot's defaults entry, at the recipe's widths (1440 desktop, a
// 760 px panel, a 375 phone) and in each state its conditions produce: the same markup and pixels; the slot resolves to
// the expected items; an organization's added item appears, a hidden one goes; clicks reach the app's handlers.
//
// A test file calls `useBrowser()` once, then uses these helpers. Load files inside tests (`once(...)`): a top-level
// await after a test() keeps node:test from finishing.
//
// SLOTS_SCREENSHOTS=1 writes output/slots/<slot id>/{before,after,diff}-<state>-<width>.png and keeps them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { declarationsForClient } from '../../platform/slots/registry.ts';
import { SLOT_HANDLERS, SLOT_CONTROLS, SLOT_SOURCES } from '../../platform/slots/handlers.ts';
import { compareImages } from '../../../../tools/slots/compare-screenshots.mjs';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const publicDir = path.join(repo, 'public');
export const read = (relative) => readFile(path.join(publicDir, relative), 'utf8');
export const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
export const keep = process.env.SLOTS_SCREENSHOTS === '1';
/** The ids a page registered that the bundle declares, and the ids it declares (the library's own are left out). */
export const LIBRARY_BUNDLE = 'libraries/app-runtime/app-slots.js';
export const declaredBy = (bundle) => [...SLOT_HANDLERS, ...SLOT_CONTROLS, ...SLOT_SOURCES].filter((entry) => entry.bundle === bundle).map((entry) => entry.id).sort();
export const registeredBy = (registered, bundle) => {
  const library = new Set(declaredBy(LIBRARY_BUNDLE));
  const declared = new Set(declaredBy(bundle));
  const ids = [...registered.handlers, ...registered.controls, ...registered.sources].filter((id) => !library.has(id));
  assert.deepEqual(ids.filter((id) => !declared.has(id)), [], `${bundle}: every id it registers is declared`);
  return ids.sort();
};
/** A promise made once, on first use. */
export const once = (fn) => { let promise = null; return () => (promise ||= fn()); };
export const WIDTHS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  panel: { viewport: { width: 1440, height: 900 }, panelWidth: 760 },
  phone: { viewport: { width: 375, height: 812 }, mobile: true }
};
/** A stub page at https://fm.test/ that serves the repository's public files (and the kit's Font Awesome). */
export async function routeFixturePage(page, body, css){
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app-kit/v1/icons.css"><style>${css}</style>${body}` });
    const file = /\/webfonts\/fa-solid-900\.woff2$/.test(url.pathname) ? path.join(publicDir, 'app-kit/v1/fonts/fa-solid-900.woff2') : path.join(publicDir, decodeURIComponent(url.pathname));
    if (!file.startsWith(publicDir)) return route.fulfill({ status: 404 });
    try { return route.fulfill({ body: await readFile(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404 }); }
  });
}
/** A fresh browser context at one of the recipe's widths, on the stub page. */
export async function fixtureContext(width, body, css){
  const size = WIDTHS[width];
  const context = await browser.newContext(size.mobile ? { viewport: size.viewport, userAgent: MOBILE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: size.viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeFixturePage(page, body, css);
  await page.goto('https://fm.test/');
  await page.evaluate(async () => { await document.fonts.load('900 16px "Font Awesome 6 Free"'); await document.fonts.ready; });
  return { context, page, errors, size };
}
export const settle = async (page) => { await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await page.waitForTimeout(80); };
/** Screenshots `selector`'s box (padded) before and after into `folder`, compares them; returns the report line. */
export async function compareShots({ before, after, selector, folder, name }){
  const clip = async (page) => page.evaluate((sel) => {
    const el = document.querySelector(sel); const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.floor(r.left - 6)), y = Math.max(0, Math.floor(r.top - 6));
    return { x, y, width: Math.min(innerWidth, Math.ceil(r.right + 6)) - x, height: Math.min(innerHeight, Math.ceil(r.bottom + 6)) - y };
  }, selector);
  await writeFile(path.join(folder, `before-${name}`), await before.screenshot({ clip: await clip(before), animations: 'disabled', caret: 'hide' }));
  await writeFile(path.join(folder, `after-${name}`), await after.screenshot({ clip: await clip(after), animations: 'disabled', caret: 'hide' }));
  const result = await compareImages(path.join(folder, `before-${name}`), path.join(folder, `after-${name}`), keep ? { diffFile: path.join(folder, `diff-${name}`) } : {});
  assert.ok(result.sameSize && result.ratio <= 0.001, `${name}: ${JSON.stringify(result)}`);
  return `${name}: ${result.differing} px`;
}
export const outFolder = async (slotId) => { const folder = keep ? path.join(repo, 'output', 'slots', slotId) : path.join(os.tmpdir(), `slots-${process.pid}-${slotId}`); await mkdir(folder, { recursive: true }); return folder; };

// ---- Shared by the migrations below: markup compared as a person, the app's CSS and tests see it ------------------
/** A canonical form of an element's subtree: tags, attributes (sorted, without the slot library's own) and text. The
 *  slot host (`<app-slot>`) stands in for the element it replaced, so `replaced` names that element's tag. */
export const canonical = (page, selector, replaced = 'div') => page.evaluate(({ selector, replaced }) => {
  const own = /^(data-slot|data-fm-slot|data-slot-item|data-slot-origin|data-slot-option|data-fm-slot-item|data-fm-editable|role|aria-label|data-slot-wrap|data-slot-mount|data-slot-context|data-fit|data-slot-tip)$/;
  const ownClass = (name) => name.startsWith('fm-slot');
  const walk = (node) => {
    // Whitespace between elements is not drawn in these flex rows; the template has it, the slot does not.
    if (node.nodeType === 3) return /^\s*$/.test(node.textContent) && node.parentElement && getComputedStyle(node.parentElement).display.includes('flex') ? '' : node.textContent.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const slot = node.tagName === 'APP-SLOT';
    const attributes = [...node.attributes].filter((a) => !(slot && own.test(a.name)) && !/^data-(slot|fm-slot|emphasis$)/.test(a.name) && !(a.name === 'class' && !a.value))
      .map((a) => a.name === 'class' ? `class="${a.value.split(/\s+/).filter((c) => c && !ownClass(c)).sort().join(' ')}"` : `${a.name}="${a.value}"`)
      .filter((a) => a !== 'class=""').sort();
    return `<${slot ? replaced : node.tagName.toLowerCase()}${attributes.length ? ' ' + attributes.join(' ') : ''}>${[...node.childNodes].map(walk).join('')}</>`;
  };
  return walk(document.querySelector(selector));
}, { selector, replaced });

// ---- Apps that draw a row from a template and adopt it into a slot (AppSlots.adopt) --------------------------------
// Each block names: the app file, the functions it needs from it (copied, real), the part of the file that is its slot
// code (from one marker to another), a page setup with fixture state (a function source run in the page with
// `{ spec, phone, panel }`), a draw (a function source returning nothing: it puts the app's markup in #root), the
// function that adopts the row, and the element compared.
export function appCode(source, functions, [from, to]){
  const fn = (name) => {
    const start = source.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n  }', start + 1) + 4);
  };
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start, `the slot section ${from}`);
  return [...functions.map(fn), source.slice(start, end)].join('\n');
}
export async function mountTemplateApp({ app, slots, width, state, overlays = {} }){
  const files = await app.files();
  const { context, page, errors, size } = await fixtureContext(width, '<div id="root"></div>', `html,body{margin:0;background:#f7f8fb;font-family:Inter,system-ui,sans-serif}${app.pageCss || ''}`);
  await page.evaluate(({ code, setup, draw, exports, spec, phone, panel }) => {
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    window.calls = [];
    (0, eval)(`(${setup})`)({ spec, phone, panel });
    (0, eval)(`${code}\nObject.assign(window,{${exports.join(',')}});`);
    (0, eval)(`(${draw})`)({ spec, phone, panel });
  }, { code: files.code, setup: app.setup.toString(), draw: app.draw.toString(), exports: app.exports, spec: app.states[state], phone: !!size.mobile, panel: size.panelWidth || 0 });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [app.slot]: files.defaults.items }, library: {}, overlays, version: 'test' });
    await page.evaluate((name) => window[name](document.getElementById('root')), app.adopt);
  }
  await settle(page);
  return { context, page, errors };
}
export const appFiles = (file, functions, section, slotId) => once(async () => ({
  code: appCode(await read(file), functions, section),
  defaults: JSON.parse(await readFile(new URL(`../fixtures/slots/${slotId}.json`, import.meta.url), 'utf8'))
}));
/** The recipe's proof for one adopted slot: every width and state is the same markup and pixels. */
export async function provePixels(app){
  const folder = await outFolder(app.slot);
  const report = [];
  for (const state of Object.keys(app.states)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountTemplateApp({ app, slots: false, width, state });
      const after = await mountTemplateApp({ app, slots: true, width, state });
      try {
        assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
        assert.equal(await after.page.evaluate((id) => !!document.querySelector(`app-slot[data-slot="${id}"]`), app.slot), true, `${state}/${width}: mounted`);
        assert.equal(await canonical(after.page, app.compare, app.replaced), await canonical(before.page, app.compare, app.replaced), `${state}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: app.compare, folder, name: `${state}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
}
export const slotIds = (page, slotId) => page.evaluate((id) => [...document.querySelector(`app-slot[data-slot="${id}"]`).children].filter((el) => !el.hidden).map((el) => el.dataset.fmSlotItem), slotId);

/** A slice of a source file from one marker to the next (both must exist). */
export const between = (raw, from, to, { includeTo = false } = {}) => {
  // Checkouts may have CRLF line endings; markers are written with \n.
  const source = raw.replace(/\r\n/g, '\n');
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `${from} … ${to}`);
  return source.slice(start, includeTo ? end + to.length : end);
};
/** The overlay test every adopted slot gets: an added item lands where the style puts it, a hidden one goes, a label
 *  changes, the buttons' clicks run once through the slot, and the bundle registers exactly what it declares. */
export async function proveBehaviour(app, { state, expected, overlay, after, clicks, calls, bundle }){
  {
    const { context, page, errors } = await mountTemplateApp({ app, slots: true, width: 'desktop', state });
    try { assert.deepEqual(await slotIds(page, app.slot), expected, `${app.slot}: the defaults`); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const { context, page, errors } = await mountTemplateApp({ app, slots: true, width: 'desktop', state, overlays: { [app.slot]: overlay } });
  try {
    assert.deepEqual(await slotIds(page, app.slot), after, `${app.slot}: with the overlay`);
    for (const selector of clicks) await page.click(selector);
    await page.waitForTimeout(30);
    assert.deepEqual(await page.evaluate(() => window.calls), calls, 'each click runs once, through the slot');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), bundle), declaredBy(bundle));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
export const ADDED = { id: 'org:help', kind: 'button', label: 'Help', icon: 'fa-circle-question', action: { type: 'route', route: { url: 'https://example.com/help' } } };

/** The slot library's three files, as the portal loads them. */
export const libraries = await Promise.all(['libraries/conditions/conditions.js', 'libraries/app-runtime/slot-resolve.js', 'libraries/app-runtime/app-slots.js'].map(read));
export let browser;
/** One headless Chrome for the test file. */
export function useBrowser(){
  test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
  test.after(async () => { await browser?.close(); });
}
/** A fixture's JSON (tests/fixtures/slots/<name>.json). */
export const fixture = (name) => readFile(new URL(`../fixtures/slots/${name}.json`, import.meta.url), 'utf8').then(JSON.parse);
