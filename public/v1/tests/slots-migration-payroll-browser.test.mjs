// The Payroll header (payroll.header.end): the real app drawn by its own buttons and through AppSlots.
// Run: node --import tsx --test tests/slots-migration-payroll-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { ADDED, canonical, compareShots, declaredBy, fixture, fixtureContext, libraries, once, outFolder, read, registeredBy, settle, slotIds, useBrowser } from './helpers/slots-migration.mjs';

useBrowser();

const SLOT = 'payroll.header.end', ROW = '[data-payroll-actions]';
const files = once(async () => ({
  runtime: await Promise.all(['libraries/app-runtime/firstmate-embeddable-apps.js', 'libraries/app-runtime/app-chrome.js'].map(read)),
  payroll: await Promise.all(['libraries/apps/payroll/core.js', 'libraries/apps/payroll/app.js'].map(read)),
  css: await read('libraries/apps/payroll/payroll.css'),
  defaults: await fixture(SLOT)
}));
const MANAGER = { '*': true };
const STATES = {
  attention: { attention: 7, permissions: MANAGER },
  quiet: { attention: 0, permissions: MANAGER },
  own_pay: { attention: 7, permissions: {} }
};
// Export and Payroll settings go into the slot's More menu in a header row under 430 px, so the slot and the app's own
// buttons are only the same from there up. A wide phone is the narrowest of those; PHONE is under it.
const SAME = ['desktop', 'panel', 'wide_phone'], PHONE = { width: 390, height: 844 }, WIDE_PHONE = { width: 480, height: 844 };
/** The Payroll tab with fixture answers; its screens are stand-ins, so only the header is under test. */
async function payroll({ slots, width, state, overlays = {}, late = false }){
  const { runtime, payroll, css, defaults } = await files();
  const { context, page, errors, size } = await fixtureContext(['desktop', 'panel'].includes(width) ? width : 'phone', '<main id="root"></main>', `html,body{margin:0;font:14px Arial,sans-serif;background:#f0f2f5}#root{height:600px}${css}`);
  if (size.mobile) await page.setViewportSize(width === 'wide_phone' ? WIDE_PHONE : PHONE);
  if (size.panelWidth) await page.evaluate((w) => { document.getElementById('root').style.width = `${w}px`; }, size.panelWidth);
  await page.evaluate((spec) => {
    window.__APP = { userOrgId: 'org', userId: 'me' };
    window.opened = [];
    window.Portal = { currentUser: { id: 'me', permissions: spec.permissions } };
    window.PayrollAPI = { approvals: { mine: async () => ({ count: 0 }) }, published: { read: async (_org, name) => (name === 'attention' ? { total: spec.attention, counts: {}, items: [] } : {}) } };
  }, STATES[state]);
  for (const content of runtime) await page.addScriptTag({ content });
  const receive = () => page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [SLOT]: defaults.items }, library: {}, overlays, version: 'test' });
  // The header itself is always AppSlots'; without the slot's data the buttons are the app's own.
  for (const content of libraries) await page.addScriptTag({ content });
  if (slots && !late) await receive();
  for (const content of payroll) await page.addScriptTag({ content });
  await page.evaluate(() => {
    const core = window.FirstMatePayrollCore;
    const stand = (id) => ({ open: () => window.opened.push(id), mount: (host) => { host.innerHTML = `<p>${id}</p>`; return {}; } });
    for (const id of ['runs', 'people', 'timesheets', 'mine', 'attention', 'export', 'review', 'exports']) core.defineView(id, stand(id));
    window.AppChrome.settingsModal = () => { window.opened.push('settings'); return { close(){} }; };
    window.tab = window.FirstMateEmbeddableApps.getApp('portal.payroll').mount({ root: document.getElementById('root'), orgId: 'org', permissions: window.Portal.currentUser.permissions });
  });
  if (STATES[state].attention && STATES[state].permissions['*']) await page.locator(`${ROW} [data-payroll-act="attention"]`).waitFor();
  if (slots && late) await receive();
  await settle(page);
  return { context, page, errors };
}

test('Payroll header: the same markup and pixels by its own buttons and by its slot, from 430 px up', async () => {
  const folder = await outFolder(SLOT);
  for (const state of Object.keys(STATES)) for (const width of SAME) {
    const before = await payroll({ slots: false, width, state }), after = await payroll({ slots: true, width, state });
    try {
      assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
      assert.equal(await after.page.locator(`app-slot[data-slot="${SLOT}"]`).count(), 1, `${state}/${width}: mounted`);
      assert.equal(await canonical(after.page, ROW, 'span'), await canonical(before.page, ROW, 'span'), `${state}/${width}: same markup`);
      await compareShots({ before: before.page, after: after.page, selector: '[data-payroll-head]', folder, name: `${state}-${width}.png` });
    } finally { await before.context.close(); await after.context.close(); }
  }
});

// `below` is measured on the row the buttons are in. On a desktop that row takes the room the header has, however few
// buttons it holds: with nothing to attend to it once shrank to its tabs and put both in More.
test('Payroll header: on a desktop Export and the gear are in the header itself, also with nothing needing attention', async () => {
  for (const width of ['desktop', 'panel']) {
    const { context, page, errors } = await payroll({ slots: true, width, state: 'quiet' });
    assert.equal(await page.locator('[data-app-header="shared"]').evaluate((header) => getComputedStyle(header).display), 'flex', 'the header as the portal draws it');
    assert.deepEqual(await page.locator(`${ROW} button:visible`).evaluateAll((buttons) => buttons.map((button) => button.dataset.payrollAct || 'more')), ['export', 'settings'], width);
    // At the end of the header, beside each other, the gear last.
    const edge = await page.evaluate((row) => { const at = (name) => document.querySelector(`${row} [data-payroll-act="${name}"]`).getBoundingClientRect(), header = document.querySelector('[data-app-header]').getBoundingClientRect(); return { order: at('export').right <= at('settings').left, gap: header.right - at('settings').right }; }, ROW);
    assert.equal(edge.order, true);
    assert.ok(edge.gap >= 0 && edge.gap <= 32, `the gear ends the header (${edge.gap}px from it)`);
    for (const name of ['export', 'settings']) await page.locator(`${ROW} [data-payroll-act="${name}"]`).click();
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.opened), ['export', 'settings']);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('Payroll header: on a phone only attention stays beside the tabs, and More has Export, then Payroll settings', async () => {
  const { context, page, errors } = await payroll({ slots: true, width: 'phone', state: 'attention' });
  const more = page.locator(`${ROW} [data-slot-more]`), entries = page.getByRole('menu').getByRole('menuitem');
  await more.waitFor();
  assert.deepEqual(await page.locator(`${ROW} [data-payroll-act]:visible`).evaluateAll((buttons) => buttons.map((button) => button.dataset.payrollAct)), ['attention']);
  const count = page.locator(`${ROW} [data-payroll-act="attention"] .fmp-count`);
  assert.equal(await count.isVisible(), true);
  assert.equal(await count.innerText(), '7');
  // Every tab is there whole: nothing to scroll to, nothing cut off, and nothing past the edge of the screen.
  const tabs = page.locator('[data-payroll-head] .app-tabs [data-payroll-view]');
  assert.deepEqual(await tabs.allInnerTexts(), ['Pay runs', 'People', 'Timesheets', 'My pay']);
  assert.deepEqual(await page.evaluate(() => {
    const strip = document.querySelector('[data-payroll-head] .app-tabs'), box = strip.getBoundingClientRect();
    const cut = [...strip.querySelectorAll('[data-payroll-view]')].filter((tab) => { const at = tab.getBoundingClientRect(); return at.left < box.left - 1 || at.right > box.right + 1 || at.right > innerWidth || tab.scrollWidth > tab.clientWidth + 1; });
    return { scrolls: strip.scrollWidth > strip.clientWidth, cut: cut.map((tab) => tab.textContent), page: document.documentElement.scrollWidth > innerWidth };
  }), { scrolls: false, cut: [], page: false });
  await more.tap();
  assert.deepEqual((await entries.allInnerTexts()).map((text) => text.trim()), ['Export', 'Payroll settings']);
  await page.screenshot({ path: path.join(await outFolder(SLOT), 'phone-more.png') });
  await entries.nth(0).tap();
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.opened), ['export']);
  await more.tap();
  await entries.nth(1).tap();
  await settle(page);
  await page.locator(`${ROW} [data-payroll-act="attention"]`).tap();
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.opened), ['export', 'settings', 'attention']);
  assert.deepEqual(errors, []);
  await context.close();

  // Someone with only their own pay has nothing to put in it.
  const own = await payroll({ slots: true, width: 'phone', state: 'own_pay' });
  assert.equal(await own.page.locator(`${ROW} button:visible`).count(), 0);
  assert.deepEqual(own.errors, []);
  await own.context.close();
});

test('Payroll header: what each person gets, an organization\'s changes, and clicks', async () => {
  const shown = async (state, overlays) => { const app = await payroll({ slots: true, width: 'desktop', state, overlays }); const ids = await slotIds(app.page, SLOT); await app.context.close(); return ids; };
  assert.deepEqual(await shown('attention'), ['attention', 'export', 'settings']);
  assert.deepEqual(await shown('quiet'), ['export', 'settings']);
  assert.deepEqual(await shown('own_pay'), []);
  assert.deepEqual(await shown('attention', { [SLOT]: { added: [ADDED], changes: { export: { hidden: true } } } }), ['attention', 'org:help', 'settings']);

  // The data arrives after the tab is open: the slot takes the buttons' place, and follows the count.
  const { context, page, errors } = await payroll({ slots: true, width: 'desktop', state: 'attention', late: true });
  assert.equal(await page.locator(`app-slot[data-slot="${SLOT}"]`).count(), 1);
  for (const id of ['attention', 'export', 'settings']) await page.locator(`${ROW} [data-payroll-act="${id}"]`).click();
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.opened), ['attention', 'export', 'settings']);
  const kept = await page.evaluateHandle((id) => document.querySelector(`app-slot[data-slot="${id}"]`), SLOT);
  await page.evaluate(() => { window.PayrollAPI.published.read = async () => ({ total: 3, counts: {}, items: [] }); window.dispatchEvent(new Event('fm:payroll:updated')); });
  await page.waitForFunction((row) => document.querySelector(`${row} .fmp-count`)?.textContent === '3', ROW);
  await page.locator('[data-payroll-view="payees"]').click();
  await settle(page);
  assert.equal(await page.evaluate((el) => el === document.querySelector('app-slot[data-slot="payroll.header.end"]') && el.isConnected, kept), true, 'the slot is kept when the tab changes');
  const registered = await page.evaluate(() => window.AppSlots.registered());
  assert.deepEqual(registeredBy(registered, 'libraries/apps/payroll/app.js'), declaredBy('libraries/apps/payroll/app.js'));
  await page.evaluate(() => window.tab.destroy());
  assert.equal(await page.locator('app-slot').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});
