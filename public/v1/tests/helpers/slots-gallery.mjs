// The shared media gallery (libraries/apps/photos/feed.js mountProjectGallery) in a stub page, for the migration tests
// of its slots (photos.gallery.toolbar, photos.gallery.dock). The real feed.js draws the gallery with each consumer's
// real options: once without AppSlots (the template's own row, the fallback) and once with the slot library and the
// slots' defaults (the row adopted into the slot). Consumers whose CSS reaches into the gallery (Docs, Documents,
// contact docs; receipts) bring that CSS, copied from their file.
import assert from 'node:assert/strict';
import { declarationsForClient } from '../../platform/slots/registry.ts';
import { between, compareShots, canonical, fixture, fixtureContext, keep, libraries, once, outFolder, read, settle, WIDTHS } from './slots-migration.mjs';

/** The gallery's slots, each with its defaults fixture. */
export const GALLERY_SLOTS = ['photos.gallery.toolbar', 'photos.gallery.dock'];
/** A slot's drawn items in order, inside its group wrappers too (legacy.group_wrappers). */
export const itemIds = (page, slotId) => page.evaluate((id) => { const slot = document.querySelector(`app-slot[data-slot="${id}"]`); return [...slot.querySelectorAll('[data-fm-slot-item]')].filter((el) => !el.hidden && el.closest('app-slot') === slot).map((el) => el.dataset.fmSlotItem); }, slotId);
const svg = (hue) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="45"><rect width="60" height="45" fill="hsl(${hue},28%,62%)"/></svg>`)}`;
export const files = once(async () => {
  const docs = await read('libraries/apps/docs/project.js');
  const receipts = await read('libraries/apps/receipts/app.js');
  const cssOf = (source, from) => between(source, from, '`);').slice(from.length);
  return {
    feed: await read('libraries/apps/photos/feed.js'),
    docsCss: cssOf(docs, "util.injectCSS?.('project_docs_tab', `"),
    receiptsCss: cssOf(receipts, "injectCSS('receipt-browser-css', `"),
    defaults: Object.fromEntries((await Promise.all(GALLERY_SLOTS.map(async (id) => [id, (await fixture(id).catch(() => null))?.items]))).filter(([, items]) => items))
  };
});

// Each consumer: the element the gallery mounts in (`[data-mount]`), the CSS it brings, and its options as a function
// source run in the page (`photos`, `projects`, `calls`). The options are the consumer's own, from its file.
const docOptions = `{ project:{ id:'p1', title:'12 Stage Street', photos }, photos, title:'', icon:'fa-folder-open', itemNoun:'document',
  extraDensityModes:[{ id:'list', label:'List', icon:'list' }], groupByDay:(mode) => mode === 'list', searchPlaceholder:'Search documents, types, or dates',
  enableProjectLinks:false, projectLinkEnabled:false, tileClass:'fm-document-tile loaded' }`;
export const CONSUMERS = {
  // photos/feed.js openTrash: the Trash modal's gallery.
  trash: { wrap: '<div data-mount></div>', options: `({ projects }) => ({ projects: projects.map((p) => ({ ...p, photos: p.photos.map((ph) => ({ ...ph, trashed_at: '2026-11-01T10:00:00Z' })) })), title: 'Trash', icon: 'fa-trash', trashMode: true, uploadLabel: '', enableProjectLinks: true })` },
  // photos/feed.js openUserModal: a person's uploaded media.
  user: { wrap: '<div data-mount></div>', options: `({ projects }) => ({ projects, title: 'Uploaded Media', uploadLabel: '', enableProjectLinks: true })` },
  // contacts/modal.js mountContactGallery: a contact's Photos & Media.
  contact: { wrap: '<div class="fm-contact-right"><div data-mount></div></div>', options: `({ photos, calls }) => ({ project:{ id:'contact:c1', title:'Dana Reyes', photos }, photos, title:'', uploadLabel:'Upload', mobileGrid:'dense', enableProjectLinks:false, projectLinkEnabled:false, deleteEnabled:false, routeScope:'contact', onUpload:() => calls.push('upload') })` },
  // docs/project.js mountFileGallery: a contact's Docs pane (C15).
  contact_docs: { docs: true, wrap: '<div class="fm-docs-wrap shared-media"><div class="fm-docs-gallery" data-mount></div></div>', options: `({ photos, calls }) => ({ ...${docOptions}, uploadLabel:'Upload', initialDensity:'comfortable', selectionEnabled:false, onUpload:() => calls.push('upload') })` },
  // receipts/app.js mountBrowser: a project's receipts.
  receipts: { receipts: true, wrap: '<div class="rb-browser" data-mount></div>', options: `({ photos, projects }) => ({ project: projects[0], projects, title:'', icon:'fa-receipt', itemNoun:'receipt', searchPlaceholder:'Search receipts, projects, uploaders, or dates', enableProjectLinks:false, projectLinkEnabled:false, includeReceipts:true, selectionEnabled:false })` },
  // docs/project.js mountDocumentGallery: the company Documents app.
  documents: { docs: true, wrap: '<div class="fm-docs-wrap shared-media"><div class="fm-docs-gallery" data-mount></div></div>', options: `({ photos, calls, state }) => ({ ...${docOptions}, project:{ id:'documents', title:'Documents', photos }, title:'Documents', uploadLabel:'', initialDensity:'comfortable', includeReceipts:true, selectionEnabled:false,
    toolbarActions:[{ id:'shown', label:'Shown', icon:'fa-sliders', tooltip:'Choose documents shown', showLabel:true, active:!!state.filtered, onClick:() => calls.push('shown') }] })` },
  // docs/project.js renderGrid: the project window's Docs tab (P30), with New (or Folder) and the selection's Move / Move to trash.
  project_docs: { docs: true, wrap: '<div class="fm-docs-wrap"><div class="fm-docs-gallery" data-mount></div></div>', options: `({ photos, calls, state }) => ({ ...${docOptions}, uploadLabel:'Upload', initialDensity:'comfortable', downloadEnabled:false, deleteEnabled:false,
    selectionActions:[...(state.folders ? [{ id:'move', label:'Move', icon:'fa-folder-open', showLabel:true, onClick:(items) => calls.push('move:' + items.length) }] : []), { id:'trash', label:'Move to trash', icon:'fa-trash', className:'danger', showLabel:true, onClick:(items) => calls.push('trash:' + items.length) }],
    onUpload:() => calls.push('upload'),
    toolbarActions:[{ id:'shown', label:'Shown', icon:'fa-sliders', tooltip:'Choose documents shown', showLabel:true, active:!!state.filtered, onClick:() => calls.push('shown') },
      ...(state.canCreate === false ? (state.folders ? [{ id:'new_folder', label:'Folder', icon:'fa-folder-plus', tooltip:'New folder', showLabel:true, onClick:() => calls.push('new_folder') }] : []) : [{ id:'new_document', label:'New', icon:'fa-plus', tooltip: state.folders ? 'New document or folder' : 'New document', showLabel:true, onClick:() => calls.push('new_document') }])] })` },
  // photos/project.js renderPhotoGallery: the project window's Photos tab (P34), with Pin to top and the portal's Share / Remove in More.
  project_photos: { wrap: '<div data-panel="photos"><div id="rPhotoFeedMount" data-mount></div></div>', options: `({ photos, calls, state }) => ({ project:{ id:'p1', title:'12 Stage Street', photos }, photos, title:'', uploadLabel:'Upload', mobileGrid:'dense', enableProjectLinks:false, projectLinkEnabled:false, routeScope:'project',
    onUpload:() => calls.push('upload'),
    selectionActions:[{ id:'pin_top', label:(items) => items.length ? 'Pin to top' : 'Pin', icon:'fa-thumbtack', onClick:(items) => calls.push('pin_top:' + items.length) },
      ...(state.portal ? [{ id:'share_customer_portal', label:'Share to Portal', icon:'fa-link', className:'primary', menu:'more', onClick:(items) => calls.push('share:' + items.length) },
        { id:'unshare_customer_portal', label:'Remove from Portal', icon:'fa-link-slash', className:'danger', menu:'more', onClick:(items) => calls.push('unshare:' + items.length) }] : [])] })` },
  // channels-ui.js: a channel's Files (typeFilters: the Filter menu).
  channel_files: { wrap: '<div class="fm-ch-files-gallery" data-mount></div>', options: `({ photos }) => ({ title:'Files', itemNoun:'file', project:{ id:'ch1', title:'Crew chat', photos }, photos, typeFilters:true, includeReceipts:true, selectionEnabled:false, enableProjectLinks:false, projectLinkEnabled:false, searchPlaceholder:'Search files, dates and uploaders' })` }
};

/** The real gallery of `consumer` at `width`, without (`slots: false`) or with the slot library and the defaults. */
export async function mountGallery({ consumer, width, slots, state = {}, overlays = {}, after = null }){
  const { feed, docsCss, receiptsCss, defaults } = await files();
  const spec = CONSUMERS[consumer];
  const size = WIDTHS[width];
  const hostStyle = `#host{position:relative;box-sizing:border-box;height:${size.mobile ? 780 : 860}px;padding:${size.mobile ? '0 12px' : '16px 22px'};width:${size.panelWidth ? `${size.panelWidth}px` : '100%'}}#host>*,[data-mount]{height:100%;min-height:0}`;
  const css = `html,body{margin:0;background:#f7f8fb;font-family:Inter,system-ui,sans-serif}${hostStyle}${spec.docs ? docsCss : ''}${spec.receipts ? receiptsCss : ''}`;
  const { context, page, errors } = await fixtureContext(width, `<div id="host">${spec.wrap}</div>`, css);
  await page.evaluate(({ phone, docs }) => {
    const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    window.__APP = { userOrgId: 'org_test', userId: 'sam' };
    window.calls = [];
    window.Portal = { cfg: window.__APP, modules: {}, util: { escapeHtml, injectCSS(id, text){ let el = document.getElementById(`css_${id}`); if (!el) { el = document.createElement('style'); el.id = `css_${id}`; document.head.append(el); } el.textContent = text; } }, ui: { showToast(){} } };
    window.PlatformAPI = { media: { fileUrl: () => '', thumbnailUrl: () => '' } };
    if (docs && phone) document.documentElement.setAttribute('data-fm-doc-phone', '');
  }, { phone: !!size.mobile, docs: !!spec.docs });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults, library: {}, overlays, version: 'test' });
  }
  await page.addScriptTag({ content: feed });
  await page.evaluate(({ options, state, svgs }) => {
    const at = '2026-10-25T15:00:00Z';
    const photos = svgs.map((src, i) => ({ id: `p${i}`, media_id: `p${i}`, src, thumb: src, content_type: 'image/svg+xml', label: `Roof ${i + 1}`, uploaded_at: at, uploaded_by_user_id: 'sam', uploaded_by_name: 'Sam Rivera', tags: i % 3 ? ['roof'] : ['gutter'] }));
    const projects = [{ id: 'p1', title: '12 Stage Street', photos }];
    const build = (0, eval)(`(${options})`);
    window.__gallery = window.Portal.PhotoFeed.mountProjectGallery(document.querySelector('[data-mount]'), build({ photos, projects, calls: window.calls, state }));
  }, { options: spec.options, state, svgs: Array.from({ length: 8 }, (_, i) => svg(i * 37 % 360)) });
  if (after) await after(page);
  await settle(page);
  return { context, page, errors };
}

/** Before and after for every consumer, width and state: the same markup and pixels in `compare`. */
export async function proveGallery({ slot, compare, cases, attributes = [] }){
  const folder = await outFolder(slot);
  const report = [];
  for (const [name, { consumer, state, after }] of Object.entries(cases)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountGallery({ consumer, width, slots: false, state, after });
      const later = await mountGallery({ consumer, width, slots: true, state, after });
      try {
        assert.deepEqual([...before.errors, ...later.errors], [], `${name}/${width}`);
        assert.equal(await later.page.evaluate((id) => !!document.querySelector(`app-slot[data-slot="${id}"]`), slot), true, `${name}/${width}: mounted`);
        assert.equal(await before.page.evaluate((id) => !!document.querySelector(`app-slot[data-slot="${id}"]`), slot), false, `${name}/${width}: the fallback`);
        // When the compared element is the slot itself, the slot library's own attributes on it (role, aria-label) are
        // left out of its markup; `attributes` then checks the element keeps today's values.
        const strip = (markup) => attributes.length ? markup.replace(/^<([a-z]+)([^>]*)>/, (tag, name, rest) => `<${name}${rest.replace(/ (role|aria-label)="[^"]*"/g, '')}>`) : markup;
        assert.equal(await canonical(later.page, compare, 'div'), strip(await canonical(before.page, compare, 'div')), `${name}/${width}: same markup`);
        // The slot library's own attributes on its host are left out of the markup; these the element keeps as before.
        const own = (page) => page.evaluate(({ compare, attributes }) => attributes.map((name) => document.querySelector(compare)?.getAttribute(name) ?? null), { compare, attributes });
        assert.deepEqual(await own(later.page), await own(before.page), `${name}/${width}: ${attributes.join(', ')}`);
        report.push(await compareShots({ before: before.page, after: later.page, selector: compare, folder, name: `${name}-${width}.png` }));
      } finally { await before.context.close(); await later.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
  return report;
}
