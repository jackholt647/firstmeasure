// The document viewer's rail (documents.viewer.rail: C19, its two sections as group wrappers), as company Documents and
// Invoices open documents in it. The real viewer (libraries/doc-viewer/firstmate-doc-viewer.js) in a stub page with the
// document engine stubbed (as tests/doc-viewer-browser.test.mjs does), once without AppSlots and once with the slot
// library and the defaults: the same markup and pixels at 1440, 760 and 375 in every state the rail has.
// Run: node --import tsx --test tests/slots-migration-doc-viewer-rail-browser.test.mjs   (in public/v1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { ADDED, MOBILE_UA, canonical, compareShots, declaredBy, fixture, keep, libraries, once, outFolder, read, registeredBy, routeFixturePage, settle, useBrowser, browser } from './helpers/slots-migration.mjs';
import { itemIds } from './helpers/slots-gallery.mjs';

useBrowser();
const RAIL = 'documents.viewer.rail';
const BUNDLE = 'libraries/doc-viewer/firstmate-doc-viewer.js';
const files = once(async () => ({ viewer: await read(BUNDLE), defaults: { [RAIL]: (await fixture(RAIL)).items } }));
// The slot's own element is a column inside the rail's column (the sections are its group wrappers): the markup is
// compared with it left out (the sections, headings and buttons as before); the pixels prove the layout.
// The slot's element is the rail's last child (its sections follow the notice and facts): drop its tag and close.
const unwrap = (markup) => markup.replace(/<section class="fmdv-rail-actions">(.*)<\/><\/>$/s, '$1</>');
// The modal follows the viewport (it is a full-window dialog, full screen at 820 px and under), so the narrow desktop
// case is a 760 px window.
const SIZES = { desktop: { width: 1440, height: 900 }, panel: { width: 760, height: 900 }, phone: { width: 375, height: 812, mobile: true } };
const PROPOSAL = { id: 'doc_proposal_1', title: 'Roof proposal', document_type: 'proposal', status: 'sent', project_id: 'project_1' };
const STATES = {
  // Company Documents: facts, no host actions; every document action once the engine is ready.
  company: { document: PROPOSAL, facts: [{ label: 'Project', value: 'Bluewater roof' }, { label: 'Amount', value: '$12,500.00' }] },
  // The engine is still loading: the document actions are there and disabled.
  engine_loading: { document: PROPOSAL, engine: 'never' },
  // A signed document: Open instead of Edit, no Send or Void.
  signed: { document: { ...PROPOSAL, id: 'doc_contract_1', status: 'signed' } },
  // No engine on this page (no Void), and a notice.
  no_runtime: { document: PROPOSAL, engine: 'none', notice: { icon: 'fa-triangle-exclamation', text: 'Production is on hold until the deposit is paid.' } },
  // Invoices: its own actions with a title (one primary, one a link, one danger), then the Document group.
  invoice: { document: { id: 'doc_invoice_inv_1', title: 'INV-1001', document_type: 'invoice', status: 'issued', project_id: 'project_1' }, actionsTitle: 'Invoice',
    actions: [{ id: 'payment', label: 'Record a payment', icon: 'fa-money-bill', primary: true }, { id: 'portal', label: 'Open the payment page', icon: 'fa-arrow-up-right-from-square', href: 'https://pay.example.test/inv_1' },
      { id: 'hidden_one', label: 'Not shown', hidden: true }, { id: 'void_invoice', label: 'Void invoice', icon: 'fa-ban', danger: true }],
    documentActions: { send: false, void: false } },
  // Host actions without a title, and no document actions at all.
  host_only: { document: { ...PROPOSAL, project_id: '' }, actions: [{ id: 'approve', label: 'Approve', icon: 'fa-check' }], documentActions: { edit: false, send: false, pdf: false, project: false, void: false } }
};

async function openViewer({ width, slots, state, overlays = {} }){
  const { viewer, defaults } = await files();
  const size = SIZES[width];
  const context = await browser.newContext(size.mobile ? { viewport: { width: size.width, height: size.height }, userAgent: MOBILE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeFixturePage(page, '<div id="root"></div>', 'html,body{margin:0;font-family:Inter,system-ui,sans-serif;background:#f7f8fb}');
  await page.goto('https://fm.test/');
  await page.evaluate(async () => { await document.fonts.load('900 16px "Font Awesome 6 Free"'); await document.fonts.ready; });
  const spec = STATES[state];
  await page.evaluate(({ engine }) => {
    window.calls = [];
    window.Portal = { cfg: { userOrgId: 'org_1' }, ui: { showToast(){} }, navigation: { navigate: (patch) => window.calls.push(`navigate:${patch.project}`) } };
    window.PlatformAPI = { projects: { get: async (org, id) => ({ document: { id, data: { title: 'Bluewater roof' } } }) } };
    if (engine === 'none') return;
    window.FirstMateEmbeddableApps = {
      mount: (host, id, context) => engine === 'never' ? new Promise(() => {}) : Promise.resolve().then(() => {
        context.params.embed.onReady({
          mountViewer: (target) => { target.innerHTML = '<div data-test-page style="position:absolute;inset:0;background:#525a66"></div>'; return { destroy(){} }; },
          openDocument: async () => window.calls.push('openDocument'), openSendModal: () => window.calls.push('openSendModal'),
          downloadPdf: () => window.calls.push('downloadPdf'), archiveDoc: async () => window.calls.push('archiveDoc')
        });
        return { destroy(){} };
      })
    };
  }, { engine: spec.engine || 'ready' });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults, library: {}, overlays, version: 'test' });
  }
  await page.addScriptTag({ content: viewer });
  await page.evaluate((spec) => {
    const actions = (spec.actions || []).map((action) => ({ ...action, run: () => window.calls.push(`host:${action.id}`) }));
    window.__viewer = window.FMDocViewer.open({ orgId: 'org_1', document: spec.document, subtitle: 'Bluewater roof', facts: spec.facts, notice: spec.notice, actionsTitle: spec.actionsTitle, actions, documentActions: spec.documentActions });
  }, spec);
  if (!spec.engine) await page.waitForSelector('[data-test-page]');
  await page.waitForTimeout(40);
  await settle(page);
  return { context, page, errors };
}

test('Document viewer rail: the slots draw the same markup and pixels as the template, at every width and state', async () => {
  const folder = await outFolder(RAIL);
  const report = [];
  for (const state of Object.keys(STATES)) {
    for (const width of Object.keys(SIZES)) {
      const before = await openViewer({ width, slots: false, state });
      const after = await openViewer({ width, slots: true, state });
      try {
        assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
        const mounted = (page) => page.evaluate(() => [...document.querySelectorAll('[data-fmdv-rail] app-slot')].map((slot) => slot.dataset.slot));
        assert.deepEqual(await mounted(before.page), [], `${state}/${width}: the fallback`);
        assert.ok((await mounted(after.page)).length, `${state}/${width}: mounted`);
        assert.equal(unwrap(await canonical(after.page, '[data-fmdv-rail]', 'section')), await canonical(before.page, '[data-fmdv-rail]', 'section'), `${state}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: '[data-fmdv-rail]', folder, name: `${state}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});

test('Document viewer rail: items per state; an overlay adds, hides and relabels; clicks reach the viewer and the host once', async () => {
  const expected = {
    company: [[], ['document_heading', 'edit', 'send', 'pdf', 'project', 'void']],
    signed: [[], ['document_heading', 'edit', 'pdf', 'project']],
    no_runtime: [[], ['document_heading', 'edit', 'send', 'pdf', 'project']],
    invoice: [['host_heading', 'payment', 'portal', 'void_invoice'], ['document_heading', 'edit', 'pdf', 'project']],
    host_only: [['approve'], []]
  };
  const inSection = (page, selector) => page.evaluate((selector) => [...document.querySelectorAll(`${selector} > [data-fm-slot-item]`)].map((el) => el.dataset.fmSlotItem), selector);
  for (const [state, [host, rail]] of Object.entries(expected)) {
    const { context, page, errors } = await openViewer({ width: 'desktop', slots: true, state });
    try {
      assert.deepEqual(await itemIds(page, RAIL), [...host, ...rail], state);
      assert.deepEqual(await inSection(page, '[data-fmdv-rail] app-slot > section.fmdv-group:not([data-fmdv-document-actions])'), host, `${state}: the host's section`);
      assert.deepEqual(await inSection(page, '[data-fmdv-rail] app-slot > section.fmdv-group[data-fmdv-document-actions]'), rail, `${state}: the Document section`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  const overlays = { [RAIL]: { added: [{ ...ADDED, group: 'document' }], changes: { send: { hidden: true }, pdf: { label: 'PDF copy' }, payment: { label: 'Take payment' } } } };
  const { context, page, errors } = await openViewer({ width: 'desktop', slots: true, state: 'invoice', overlays });
  try {
    assert.deepEqual(await itemIds(page, RAIL), ['host_heading', 'payment', 'portal', 'void_invoice', 'document_heading', 'edit', 'pdf', 'project', 'org:help']);
    assert.equal(await page.locator('[data-fmdv-action="doc-pdf"] span').innerText(), 'PDF copy');
    assert.equal(await page.locator('[data-fmdv-action="payment"] span').innerText(), 'Take payment');
    for (const selector of ['[data-fmdv-action="payment"]', '[data-fmdv-action="void_invoice"]', '[data-fmdv-action="doc-pdf"]', '[data-fmdv-action="doc-edit"]']) await page.click(selector);
    await page.waitForTimeout(30);
    assert.deepEqual(await page.evaluate(() => window.calls), ['host:payment', 'host:void_invoice', 'downloadPdf', 'openDocument'], 'each click runs once, through the slot');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), BUNDLE), declaredBy(BUNDLE));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  // Open project closes the viewer and goes to the project's Docs tab, once.
  {
    const { context, page, errors } = await openViewer({ width: 'desktop', slots: true, state: 'company' });
    try {
      await page.click('[data-fmdv-action="doc-project"]');
      assert.deepEqual(await page.evaluate(() => window.calls), ['navigate:project_1']);
      assert.equal(await page.locator('[data-fm-doc-viewer]').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});
