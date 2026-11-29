// The shared media gallery's selection dock (photos.gallery.dock: P31, C14) with its host actions in their own group
// element (legacy.group_wrappers), in every consumer that lets media be selected.
// Run: node --import tsx --test tests/slots-migration-gallery-dock-browser.test.mjs   (in public/v1). Helpers and the
// recipe: tests/helpers/slots-migration.mjs and tests/helpers/slots-gallery.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADDED, declaredBy, registeredBy, useBrowser } from './helpers/slots-migration.mjs';
import { itemIds, mountGallery, proveGallery } from './helpers/slots-gallery.mjs';

useBrowser();
const DOCK = 'photos.gallery.dock';
const BUNDLE = 'libraries/apps/photos/feed.js';
/** Ticks the first `count` tiles (the tile's own tick, as a person does), then lets the dock slide in. */
const select = (count = 1) => async (page) => {
  for (let index = 0; index < count; index += 1) {
    const tile = page.locator('[data-mount] .pf-thumb').nth(index);
    await tile.hover();
    await tile.locator('.pf-select').click();
  }
  await page.waitForSelector('.pf-seldock.open');
  await page.waitForTimeout(260);
};
const then = (...steps) => async (page) => { for (const step of steps) await step(page); };
const click = (selector) => async (page) => { await page.click(selector); await page.waitForTimeout(60); };

test('Selection dock: the slot draws the same markup and pixels as the template, in every consumer, width and state', async () => {
  const cases = {
    user_one: { consumer: 'user', after: select(1) },
    user_two_download_open: { consumer: 'user', after: then(select(2), click('[data-selection-download]')) },
    user_all: { consumer: 'user', after: then(select(1), click('[data-selection-all]')) },
    trash: { consumer: 'trash', after: select(1) },
    contact: { consumer: 'contact', after: select(1) },
    project_docs: { consumer: 'project_docs', after: select(1) },
    project_docs_folders: { consumer: 'project_docs', state: { folders: true }, after: select(2) },
    project_photos: { consumer: 'project_photos', after: select(1) },
    project_photos_portal: { consumer: 'project_photos', state: { portal: true }, after: select(1) },
    project_photos_more_open: { consumer: 'project_photos', state: { portal: true }, after: then(select(1), click('[data-selection-more]')) }
  };
  await proveGallery({ slot: DOCK, compare: '.pf-seldock', cases, attributes: ['role', 'aria-label'] });
});

test('Selection dock: consumers that do not select have no dock, as before', async () => {
  for (const consumer of ['contact_docs', 'receipts', 'documents', 'channel_files']) {
    const { context, page, errors } = await mountGallery({ consumer, width: 'desktop', slots: true });
    try {
      assert.equal(await page.locator('[data-mount] .pf-thumb .pf-select').count(), 0, `${consumer}: no ticks`);
      assert.equal(await page.locator('.pf-seldock').count(), 0, consumer);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('Selection dock: items per state; an overlay adds, hides and relabels; clicks reach the gallery and the host once', async () => {
  const expected = [
    ['user', {}, ['selection', 'primary_separator', 'download', 'delete_separator', 'delete'], []],
    ['trash', {}, ['selection', 'primary_separator', 'restore', 'delete_separator', 'delete_forever'], []],
    ['contact', {}, ['selection', 'primary_separator', 'download'], []],
    ['project_docs', { folders: true }, ['selection', 'actions_separator', 'move', 'trash'], ['move', 'trash']],
    // Share and Remove are in More (overflow_priority 0), listed in its menu, not in the row.
    ['project_photos', { portal: true }, ['selection', 'actions_separator', 'pin_top', 'more', 'primary_separator', 'download', 'delete_separator', 'delete'], ['pin_top', 'more']]
  ];
  for (const [consumer, state, dock, grouped] of expected) {
    const { context, page, errors } = await mountGallery({ consumer, width: 'desktop', slots: true, state, after: select(1) });
    try {
      assert.deepEqual(await itemIds(page, DOCK), dock, consumer);
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.pf-seldock .pf-seldock-group[role="group"] > [data-fm-slot-item]')].map((el) => el.dataset.fmSlotItem)), grouped, `${consumer}: the host group's element`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  const overlays = {
    [DOCK]: { added: [ADDED], changes: { delete: { label: 'Bin it' }, unshare_customer_portal: { hidden: true }, share_customer_portal: { label: 'Send to portal' }, pin_top: { hidden: true } } }
  };
  const { context, page, errors } = await mountGallery({ consumer: 'project_photos', width: 'desktop', slots: true, state: { portal: true }, overlays, after: select(2) });
  try {
    // An added item lands in the host group (the first group that takes added items), after More.
    assert.deepEqual(await itemIds(page, DOCK), ['selection', 'actions_separator', 'more', 'org:help', 'primary_separator', 'download', 'delete_separator', 'delete']);
    assert.equal(await page.locator('[data-selection-delete]').getAttribute('aria-label'), 'Bin it');
    // More lists what the slot resolves there: the hidden Remove is gone, Share has the organization's label.
    await page.click('[data-selection-more]');
    assert.deepEqual(await page.locator('[data-selection-more-menu] button').allInnerTexts(), ['Send to portal']);
    await page.click('[data-selection-more-menu] [data-selection-extra="share_customer_portal"]');
    await page.waitForTimeout(30);
    assert.deepEqual(await page.evaluate(() => window.calls), ['share:2'], 'the host action runs once, from More');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), BUNDLE), declaredBy(BUNDLE));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  // Row actions and the dock's own buttons run once through the slot; Clear and Select all stay the gallery's.
  {
    const { context, page, errors } = await mountGallery({ consumer: 'project_docs', width: 'desktop', slots: true, state: { folders: true }, after: select(2) });
    try {
      await page.click('[data-selection-extra="move"]');
      await page.click('[data-selection-extra="trash"]');
      await page.waitForTimeout(30);
      assert.deepEqual(await page.evaluate(() => window.calls), ['move:2', 'trash:2']);
      await page.click('[data-selection-all]');
      assert.match(await page.locator('[data-selection-count]').innerText(), /^8 selected$/);
      await page.click('[data-selection-clear]');
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.pf-seldock').count(), 0, 'clearing slides the dock away');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  // Delete and Delete forever ask first (the platform confirm, answered No here): each click asks once.
  for (const [consumer, selector, title] of [['user', '[data-selection-delete]', 'Delete Media'], ['trash', '[data-selection-hard-delete]', 'Empty Trash']]) {
    const { context, page, errors } = await mountGallery({ consumer, width: 'desktop', slots: true, after: async (page) => {
      await page.evaluate(() => { window.PlatformUI = { confirm: async (message, options) => { window.calls.push(options.title); return false; } }; });
      await select(1)(page);
    } });
    try {
      await page.click(selector);
      await page.waitForTimeout(30);
      assert.deepEqual(await page.evaluate(() => window.calls), [title], `${consumer}: once`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});
