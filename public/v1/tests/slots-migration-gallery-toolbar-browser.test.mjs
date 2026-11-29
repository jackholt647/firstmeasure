// The shared media gallery's toolbar (photos.gallery.toolbar: P30, P34, C13, C15), in every consumer that draws it.
// Run: node --import tsx --test tests/slots-migration-gallery-toolbar-browser.test.mjs   (in public/v1). Helpers and the
// recipe: tests/helpers/slots-migration.mjs and tests/helpers/slots-gallery.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADDED, declaredBy, registeredBy, slotIds, useBrowser } from './helpers/slots-migration.mjs';
import { CONSUMERS, mountGallery, proveGallery } from './helpers/slots-gallery.mjs';

useBrowser();
const SLOT = 'photos.gallery.toolbar';
const BUNDLE = 'libraries/apps/photos/feed.js';
const openTags = async (page) => { await page.click('[data-local-tags]'); };

test('Gallery toolbar: the slot draws the same markup and pixels as the template, in every consumer, width and state', async () => {
  const cases = {
    ...Object.fromEntries(Object.keys(CONSUMERS).map((consumer) => [consumer, { consumer }])),
    // States the toolbar has: Tags (or Filter) open, a host action active, Folder or nothing instead of New.
    contact_tags_open: { consumer: 'contact', after: openTags },
    channel_filter_open: { consumer: 'channel_files', after: openTags },
    project_docs_tags_open: { consumer: 'project_docs', after: openTags },
    project_docs_filtered: { consumer: 'project_docs', state: { filtered: true } },
    project_docs_folder_only: { consumer: 'project_docs', state: { canCreate: false, folders: true } },
    project_docs_no_create: { consumer: 'project_docs', state: { canCreate: false } },
    documents_filtered: { consumer: 'documents', state: { filtered: true } },
    project_photos_tags_open: { consumer: 'project_photos', after: openTags }
  };
  await proveGallery({ slot: SLOT, compare: '.pf-toolbar', cases });
});

test('Gallery toolbar: items per consumer; an overlay adds, hides and relabels; clicks reach the gallery and the host once', async () => {
  const expected = {
    trash: ['search', 'density', 'tags'], user: ['search', 'density', 'tags'], contact: ['search', 'density', 'tags', 'upload'],
    contact_docs: ['search', 'density', 'tags', 'upload'], receipts: ['search', 'density', 'tags'], documents: ['search', 'density', 'tags', 'shown'],
    project_docs: ['search', 'density', 'tags', 'shown', 'new_document', 'upload'], project_photos: ['search', 'density', 'tags', 'upload'], channel_files: ['search', 'density', 'tags']
  };
  for (const [consumer, ids] of Object.entries(expected)) {
    const { context, page, errors } = await mountGallery({ consumer, width: 'desktop', slots: true });
    try { assert.deepEqual(await slotIds(page, SLOT), ids, consumer); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const overlays = { [SLOT]: { added: [ADDED], changes: { shown: { hidden: true }, new_document: { label: 'Create' } } } };
  const { context, page, errors } = await mountGallery({ consumer: 'project_docs', width: 'desktop', slots: true, overlays });
  try {
    assert.deepEqual(await slotIds(page, SLOT), ['search', 'density', 'tags', 'new_document', 'upload', 'org:help']);
    assert.equal((await page.locator('[data-gallery-toolbar-action="new_document"] span').innerText()).trim(), 'Create');
    for (const selector of ['[data-gallery-toolbar-action="new_document"]', '[data-photo-feed-upload]']) await page.click(selector);
    await page.waitForTimeout(30);
    assert.deepEqual(await page.evaluate(() => window.calls), ['new_document', 'upload'], 'each click runs once, through the slot');
    // The adopted parts stay the gallery's: Tags opens its menu, density changes the tiles, the search filters.
    await page.click('[data-local-tags]');
    assert.equal(await page.locator('app-slot [data-local-tag-menu]').count(), 1, 'Tags opens its menu inside the slot');
    await page.click('[data-local-tags-close]');
    await page.waitForTimeout(250);
    await page.click('.pf-density [data-density="compact"]');
    assert.equal(await page.locator('.pf-wrap').getAttribute('data-density'), 'compact');
    assert.equal(await page.locator(`app-slot[data-slot="${SLOT}"]`).count(), 1, 'the slot is drawn again after the gallery redraws');
    await page.fill('.pf-search input', 'Roof 3');
    await page.waitForTimeout(30);
    assert.equal(await page.locator('[data-photo-feed-id]').count(), 1, 'the search still filters');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), BUNDLE), declaredBy(BUNDLE));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Gallery toolbar: two galleries on one page keep their own rows', async () => {
  const { context, page, errors } = await mountGallery({ consumer: 'project_docs', width: 'desktop', slots: true, after: async (page) => {
    await page.evaluate(() => {
      const second = document.createElement('div'); second.id = 'second'; second.style.height = '400px'; document.body.appendChild(second);
      const photos = [{ id: 'q1', media_id: 'q1', src: '', thumb: '', content_type: 'image/png', label: 'Other', uploaded_at: '2026-10-25T15:00:00Z' }];
      window.Portal.PhotoFeed.mountProjectGallery(second, { project: { id: 'p2', title: 'Other', photos }, photos, title: '', uploadLabel: 'Upload', onUpload: () => window.calls.push('second-upload') });
    });
  } });
  try {
    // A redraw of the first (its density) keeps its own Shown and New; the second has neither.
    await page.click('[data-mount] .pf-density [data-density="loose"]');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('app-slot[data-slot="photos.gallery.toolbar"]')].map((slot) => [...slot.children].map((el) => el.dataset.fmSlotItem))),
      [['search', 'density', 'tags', 'shown', 'new_document', 'upload'], ['search', 'density', 'tags', 'upload']]);
    await page.click('#second [data-photo-feed-upload]');
    await page.click('[data-mount] [data-photo-feed-upload]');
    assert.deepEqual(await page.evaluate(() => window.calls), ['second-upload', 'upload']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
