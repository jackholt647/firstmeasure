// Operations settings (materials/settings.js): one set of sub-tabs shown in a project's Operations tab (the gear opens a
// modal with every sub-tab) and, for the ones with no Settings page of their own, in Settings › Material calculations
// (mountInline, GP-73). Each sub-tab mounts the panel the Settings app already uses (price
// book, suppliers, calculations) or the Materials tab's resource categories. A sub-tab shows only when the organization
// has its feature on and the person may use it; with none allowed there is no gear and no Settings section. With the
// assistant, both are the agentic flow operations_settings (GP-375), played by the one player (libraries/flows/agentic.js,
// with the real assistant library): the sub-tabs are its settings widget, the conversation on the right; on a phone one
// chat with the settings as its pane.
// Set MTS_SHOTS to a directory to save screenshots of both surfaces at 1600x1000 and 1280x800.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile, mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';

const publicRoot = new URL('../../', import.meta.url);
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf' };
const FONT_AWESOME = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css';
const shots = process.env.MTS_SHOTS || '';

// The page is styled like the portal: fonts.css (which names Montserrat for bare divs, buttons and inputs), the
// platform font on the body, and the Font Awesome version the portal loads.
const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="${FONT_AWESOME}" crossorigin="anonymous"><style>body{margin:0;font-family:'Inter',system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f5f6f8}</style></head><body><div id="rOverlay" class="r-overlay"><div class="r-tab-content" style="display:flex;height:700px"><aside class="r-tab-sidebar" style="width:420px;position:relative"></aside><div class="r-tab-main" id="main" style="flex:1"></div></div></div><div id="settingsPane" style="padding:24px 24px 0"></div></body></html>`;

async function serve(){
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    if (path === '/fonts.css' || path.startsWith('/fonts/') || path.startsWith('/libraries/')) {
      try {
        const body = await readFile(new URL(path.slice(1), publicRoot));
        res.setHeader('Content-Type', types[path.slice(path.lastIndexOf('.'))] || 'text/plain');
        res.end(body);
      } catch { res.statusCode = 404; res.end(); }
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// Stubs for what the tab and the panels read and write; every call is recorded in window.calls.
async function stub(page, port, { perms = true, flags = ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.assistant'], off = [], supplierTools = 'real', assistant = true, chrome = false } = {}){
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(({ perms, flags, off, assistant }) => {
    const calls = window.calls = [];
    const TYPES = window.TYPES = [['material', 'Materials'], ['labor', 'Labor'], ['equipment', 'Equipment']].map(([id, name]) => ({ id, name, icon: 'fa-box', color: '#123456', revision: 1 }));
    window.__APP = { userOrgId: 'org' };
    window.FirstMateEmbeddableApps = { registerApp(app){ window.mtApp = app; } };
    const known = (group, flag) => flags.includes(`${group}.${flag}`) ? true : off.includes(`${group}.${flag}`) ? false : undefined;
    window.Portal = { util: { hasPerm: () => perms }, cfg: { userOrgId: 'org' }, modules: {}, navigation: { registerHandler(){}, read: () => ({}) },
      appFlags: { current: () => ({}), has: (group, flag) => known(group, flag) === true, value: (group, flag, fallback) => known(group, flag) ?? fallback } };
    window.DEFAULTS = () => ({ materials: { enabled: true, waste: { base_percent: 10, per_cut_foot_percent: 0.4, steep_percent: 4, min_percent: 8, max_percent: 20 }, rules: [
      { key: 'shingles', enabled: true, label: 'Shingles', group: 'Roofing', terms: [{ measurement: 'roof.squares', factor: 1 }], waste: 'roof', package: { unit: 'bundle', coverage: 0.3333 }, product_id: 'p1', product_type: '' },
      { key: 'drip', enabled: true, label: 'Drip edge', group: 'Roofing', terms: [{ measurement: 'roof.eaves', factor: 1 }, { measurement: 'roof.rakes', factor: 1 }], waste: 5, product_id: '', product_type: 'drip edge' }] },
      labor: { enabled: true, items: [{ item: 'tear_off', enabled: true }] } });
    window.CATALOG = { measurements: [{ id: 'roof.squares', label: 'Roof squares', unit: 'sq' }, { id: 'roof.eaves', label: 'Eaves', unit: 'lf' }, { id: 'roof.rakes', label: 'Rakes', unit: 'lf' }], work_items: [{ id: 'tear_off', label: 'Tear off', description: 'Remove the old roof.' }, { id: 'install', label: 'Install', description: 'Install the new roof.' }] };
    window.MaterialsAPI = {
      request: async (path, options = {}) => {
        calls.push(['materials-request', path, options.method || 'GET', options.body]);
        if (path.endsWith('/settings/conversation')) return { thread: { id: 'thread_materials', subject_id: 'materials-settings' } };
        if (path.includes('measurement-defaults')) return options.method === 'PUT' ? { settings: options.body.settings, revision: 1 } : { settings: window.DEFAULTS(), industry: window.DEFAULTS(), catalog: window.CATALOG, revision: 0, stored: false };
        return { ledger: { revision: 0, sets: [], orders: [], deliveries: [] } };
      },
      resourceTypes: {
        list: async () => ({ resource_types: TYPES.map((row) => ({ ...row })) }),
        create: async (org, input) => { calls.push(['type-create', input.name, org]); return { resource_type: { ...input, revision: 1 } }; },
        patch: async (org, id, input) => { calls.push(['type-patch', id, input.name, input.line_item_sources, org]); return { resource_type: { ...input, revision: (input.expected_revision || 0) + 1 } }; },
        archive: async (org, id) => { calls.push(['type-archive', id, org]); return {}; }
      },
      suppliers: { list: async (org) => { calls.push(['suppliers-list', org]); return { suppliers: [{ id: 'sup1', name: 'ABC Supply', revision: 1, offerings: [{ item_id: 'p1', sku: '', price_cents: 3200 }], locations: [] }] }; } },
      projects: { list: async () => ({ material_lists: [], resource_types: TYPES }) },
      labor: { requirements: async () => ({ status: 'empty', requirements: [], counts: { open: 0, warning: 0, covered: 0 } }) },
      lists: {}, orders: {}
    };
    window.PlatformAPI = {
      baseUrl: () => `${location.origin}/v1/platform`,
      request: async (path, options = {}) => {
        if (String(path).includes('/agentic/')) {
          calls.push(['flow-conversation', String(path).replace(/^.*\/v1\/flows\//, ''), options.method || 'GET', options.body]);
          return { ok: true, thread: window.THREAD, flow: window.FLOW };
        }
        return path.includes('calculus') ? { ledger: { sets: [] } } : { documents: [] };
      },
      publication: { list: async () => ({ items: [] }), read: async (org, input) => input?.provider === 'materials-inputs' ? { value: [{ id: 'p1', name: 'Architectural shingles', type: 'Shingles' }, { id: 'p2', name: 'Drip edge 10ft', type: 'Drip edge' }] } : { status: 'missing' } },
      media: { list: async () => ({ media: [] }) }
    };
    // The price book renderer is the shared library; this stands in for it and records mounts.
    window.FirstMatePricebook = { configure(options){ calls.push(['pricebook-configure', options.currentOrganizationId?.()]); }, loadState: async () => {}, getState: () => ({ items: [{ id: 'p1', name: 'Architectural shingles', unit: 'bundle', internal_cost: 32 }] }),
      mount(host){ calls.push(['pricebook-mount']); host.innerHTML = '<div data-stub-pricebook>Price book items</div>'; return { destroy(){ calls.push(['pricebook-destroy']); } }; } };
    // The agent: the flow operations_settings (config library) as its conversation route answers it, and the assistant's
    // messages; the assistant library and the player are the real ones (loaded below).
    window.THREAD = { id: 'thread_ops', title: 'Operations settings', subject_id: 'agentic-flow:operations_settings', updated_at: '2026-11-30T00:00:00Z' };
    window.FLOW = { id: 'operations_settings', version: 0, name: 'Operations settings', icon: 'fa-sliders', style: { id: 'agentic_workspace', params: { container: 'modal', chat_side: 'right', chat_width: 28 } },
      agent: { title: 'Operations settings', icon: 'fa-sliders', instructions: 'Help with the settings.', open: 'settings', subject: 'none',
        opening: [{ content: 'I can help with your price book, suppliers and calculations.' }],
        widgets: [{ id: 'settings', label: 'Settings', icon: 'fa-sliders', source: 'host', phone: 'pane' }] },
      steps: [{ id: 'settings', title: 'Change the Operations settings' }] };
    window.MESSAGES = [{ id: 'm1', role: 'assistant', content: 'I can help with your price book, suppliers and calculations.', created_at: '2026-11-30T00:00:00Z', data: { source: 'agentic_flow_opening', flow_id: 'operations_settings' } }];
    if (assistant) window.AssistantAPI = {
      context: async () => ({ main_thread: null, threads: [], agents: [], dashboard: [] }),
      thread: async () => ({ thread: window.THREAD, messages: JSON.parse(JSON.stringify(window.MESSAGES)) }),
      send: async (org, thread, body) => {
        calls.push(['assistant-send', org, thread, body]);
        const reply = { id: 'r' + calls.length, role: 'assistant', content: 'Done.', data: {} };
        window.MESSAGES.push({ id: 'u' + calls.length, role: 'user', content: body.message, data: {} }, reply);
        return { assistant_message: reply, thread: window.THREAD };
      }
    };
    window.FirstMateWidgets = { mount: (stage) => { stage.textContent = '3D model'; return { setVisible(){}, destroy(){} }; } };
    window.activeProject = { id: 'p1', title: 'Saved' };
    window.host = { kind: 'project_workspace', getProject: () => window.activeProject, getActivePreviewTab: () => 'materials' };
  }, { perms, flags, off, assistant });
  if (assistant) {
    await page.addScriptTag({ url: '/libraries/doc-markdown/firstmate-markdown.js' });
    await page.addScriptTag({ url: '/libraries/platform-assistant/platform-assistant.js' });
  }
  if (supplierTools === 'real') await page.addScriptTag({ url: '/libraries/guided-experiences/supplier-columns.js?v=test' });
  await page.addScriptTag({ url: '/libraries/platform-widgets/scope-data.js' });
  // The portal and every app's bundles load app-chrome.js (AppChrome.settingsModal, GP-624); without it the settings
  // open in their own window.
  if (chrome) await page.addScriptTag({ url: '/libraries/app-runtime/app-chrome.js' });
  await page.addScriptTag({ url: '/libraries/apps/materials/settings.js?v=test' });
  return errors;
}

async function openTab(page){
  await page.addScriptTag({ url: '/libraries/apps/materials/project.js?v=test' });
  await page.evaluate(() => {
    const project = window.activeProject;
    window.handle = window.mtApp.mount({ project, projectId: project.id, entityId: project.id, orgId: 'org', active: true, panelRoot: document.getElementById('main'), sidebarRoot: document.querySelector('aside'), overlayRoot: document.getElementById('rOverlay'), host: window.host, projectWorkspace: window.host });
  });
  // The column's own New sublist (on a phone the column heading is hidden: the header names the list on screen, GP-399).
  await page.locator('.mt-resource-column [data-mt-new-category-list="material"]').waitFor({ state: 'attached' });
}

const visiblePane = (page) => page.evaluate(() => [...document.querySelectorAll('[data-mts-pane]')].filter((pane) => !pane.hidden).map((pane) => pane.dataset.mtsPane));
const selectedTab = (page) => page.evaluate(() => document.querySelector('.mts-tab[aria-selected="true"]')?.dataset.mtsTab);
const tabIds = (page) => page.evaluate(() => [...document.querySelectorAll('[data-mts-tab]')].map((tab) => tab.dataset.mtsTab));

// Every element in the shell renders in the rest of the portal's font: fonts.css's Montserrat, which a portal tab's divs,
// buttons and inputs get. Never the body's Inter, which is not loaded, so it shows a system font (GP-15). A supplier's
// initials (.gxsc-badge) are set in their own font wherever they show.
async function assertFonts(page, scope){
  await page.evaluate(() => document.fonts.ready);
  const report = await page.evaluate((scope) => {
    const portal = getComputedStyle(document.querySelector('.r-tab-content')).fontFamily;
    const wrong = [...document.querySelectorAll(`${scope}, ${scope} *`)].filter((el) => el.getClientRects().length && !el.closest('i, svg, .fma-ws-chat, .fma-ws-compose, .fma-split, .fmaf-head, [data-stub-pricebook], .gxsc-badge') && !/^(I|SVG|PATH)$/i.test(el.tagName))
      .map((el) => ({ tag: el.tagName, cls: String(el.className).split(' ')[0], font: getComputedStyle(el).fontFamily })).filter((row) => row.font !== portal);
    return { portal, wrong: wrong.slice(0, 8), count: wrong.length };
  }, scope);
  assert.match(report.portal, /^'?Montserrat/);
  assert.deepEqual(report.wrong, [], `${report.count} elements use another font than the portal's (${report.portal})`);
}

// Every tab icon is a Font Awesome 6.0 glyph (the portal's version): its ::before has content.
async function assertIcons(page){
  const ready = await page.evaluate(() => [...document.styleSheets].some((sheet) => String(sheet.href).includes('font-awesome')));
  assert.ok(ready, 'Font Awesome loads in the fixture');
  const icons = await page.evaluate(() => [...document.querySelectorAll('.mts-tab i, .mts-mark i, .fmaf-mark i')].map((i) => [i.className, getComputedStyle(i, '::before').content]));
  assert.ok(icons.length >= 2);
  for (const [name, content] of icons) assert.ok(content && content !== 'none' && content !== 'normal' && content !== '""', `${name} has a glyph`);
}

async function shot(page, name){
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('the gear opens Operations settings as the agentic flow; its sub-tabs switch, each mounting its existing panel, beside the agent', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = await stub(page, server.address().port);
    await openTab(page);
    const gear = page.locator('[data-mt-materials-settings]');
    await gear.waitFor();
    assert.equal(await gear.getAttribute('aria-label'), 'Operations settings');
    assert.equal(await gear.getAttribute('data-fm-tooltip'), 'Operations settings', 'a tooltip, not subtitle text');
    assert.equal(await page.evaluate(() => document.querySelector('.mt-workspace-actions').lastElementChild.matches('[data-mt-materials-settings]')), true);

    await gear.click();
    await page.locator('.fmaf-overlay.is-open [data-mts-shell="widget"]').waitFor();
    assert.deepEqual(await tabIds(page), ['pricebook', 'suppliers', 'calculations', 'categories', 'workforce']);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-mts-tab]')].map((tab) => tab.textContent.trim())), ['Price book', 'Suppliers', 'Calculations', 'Resource categories', 'Crews and Subcontractors']);
    // The player's window: its title, the flow's icon and a close X; the sub-tabs are its one widget (no widget chips).
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf-overlay > .fmaf').getAttribute('role')), 'dialog');
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Operations settings');
    assert.equal(await page.locator('.fmaf-chips').isVisible(), false);
    assert.equal(await page.locator('.mts-overlay').count(), 0, 'no window of its own');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-mts-tab]')].every((tab) => tab.dataset.fmTooltip.length > 10)), true);
    // It nearly fills the window it opens in, with a small inset.
    await page.waitForTimeout(400);
    const box = await page.locator('.fmaf-overlay > .fmaf').boundingBox();
    assert.ok(box.x >= 16 && box.x <= 24 && box.y >= 16 && box.y <= 24 && 1600 - box.x - box.width <= 24 && 1000 - box.y - box.height <= 24, JSON.stringify(box));
    assert.equal(await selectedTab(page), 'pricebook');
    assert.deepEqual(await visiblePane(page), ['pricebook']);
    await page.locator('[data-stub-pricebook]').waitFor();
    const inkAt = () => page.evaluate(() => document.querySelector('.mts-ink').style.transform);
    const firstInk = await inkAt();

    // The agent is on the right, in the flow's conversation (the organization's), and told the open sub-tab.
    await page.locator('.fmaf-ws .fma-msg.assistant', { hasText: 'I can help with your price book' }).waitFor();
    let calls = await page.evaluate(() => window.calls);
    assert.ok(calls.some(([kind, path, method]) => kind === 'flow-conversation' && path === 'organizations/org/agentic/operations_settings/conversation' && method === 'POST'));
    const agentBox = await page.locator('.fmaf-ws > .fma-ws-chat').boundingBox();
    const settingsBox = await page.locator('[data-mts-shell="widget"]').boundingBox();
    assert.ok(agentBox.width >= 300 && agentBox.x > settingsBox.x + settingsBox.width - 2, 'the agent is on the right of the settings');
    assert.ok(settingsBox.width > agentBox.width * 1.5, 'the settings have most of the room');
    const ask = async (text) => { const field = page.locator('.fma-ws-compose textarea').first(); await field.click(); await field.fill(text); await page.keyboard.press('Enter'); };
    await ask('Which items are missing a cost?');
    await page.waitForFunction(() => window.calls.some(([kind]) => kind === 'assistant-send'));
    const sent = (await page.evaluate(() => window.calls)).find(([kind]) => kind === 'assistant-send');
    assert.equal(sent[1], 'org');
    assert.equal(sent[2], 'thread_ops');
    assert.equal(sent[3].ui_context.surface, 'agentic_flow');
    assert.equal(sent[3].ui_context.settings_tab, 'pricebook');
    assert.equal(sent[3].ui_context.projectId, 'p1');
    await assertFonts(page, '.fmaf-overlay');
    await assertIcons(page);
    await shot(page, 'modal-1600-pricebook');

    // Suppliers (GP-246): the Settings supplier editor fills the pane, its list first; every read names the organization id.
    await page.locator('[data-mts-tab="suppliers"]').click();
    assert.equal(await selectedTab(page), 'suppliers');
    assert.deepEqual(await visiblePane(page), ['suppliers']);
    await page.locator('[data-mts-pane="suppliers"] [data-mts-supplier-panel] .sup').waitFor();
    await page.waitForFunction(() => /ABC Supply/.test(document.querySelector('[data-mts-pane="suppliers"]').innerText));
    calls = await page.evaluate(() => window.calls);
    assert.ok(calls.some(([kind]) => kind === 'suppliers-list'));
    assert.ok(calls.filter(([kind]) => kind === 'suppliers-list').every(([, org]) => org === 'org'), 'every supplier read names the organization id');
    assert.doesNotMatch(await page.locator('[data-mts-pane="suppliers"]').innerText(), /function|exceeding|max param length|could not/i);
    assert.notEqual(await inkAt(), firstInk, 'the active tab indicator moves');
    await assertFonts(page, '.fmaf-overlay');
    await shot(page, 'modal-1600-suppliers');

    // Calculations: the measurement defaults editor, loaded on demand, compact rows with folded details.
    await page.locator('[data-mts-tab="calculations"]').click();
    assert.deepEqual(await visiblePane(page), ['calculations']);
    await page.locator('[data-mts-pane="calculations"] [data-md-rule="0"]').waitFor();
    assert.ok((await page.evaluate(() => window.calls)).some(([kind, path]) => kind === 'materials-request' && String(path).includes('measurement-defaults')));
    assert.equal(await page.locator('[data-mts-pane="calculations"] select').count(), 0, 'no native dropdowns');
    assert.equal(await page.locator('[data-mts-pane="calculations"] .md-details').count(), 0, 'details start folded');
    assert.equal(await page.locator('[data-mts-pane="calculations"] p').count(), 0, 'explanations are tooltips, not paragraphs');
    // The price book item is a custom dropdown.
    await page.locator('[data-md-rule="1"] [data-md-dd="product"]').click();
    await page.locator('.md-dd-pop .md-dd-opt', { hasText: 'Drip edge 10ft' }).click();
    await page.waitForFunction(() => window.calls.some(([kind, path, method, body]) => kind === 'materials-request' && method === 'PUT' && body?.settings?.materials?.rules?.[1]?.product_id === 'p2'));
    // Details unfold under the row: the measurement and waste choices are a dropdown and segmented controls.
    await page.locator('[data-md-rule="1"] .md-icon[data-md-toggle]').click();
    await page.locator('[data-md-rule="1"] .md-details').waitFor();
    await page.locator('[data-md-rule="1"] [data-md-field="waste_kind"] [data-md-seg="roof"]').click();
    await page.waitForFunction(() => window.calls.some(([kind, , method, body]) => kind === 'materials-request' && method === 'PUT' && body?.settings?.materials?.rules?.[1]?.waste === 'roof'));
    await page.locator('[data-md-rule="1"] [data-md-term="1"] [data-md-dd="measurement"]').click();
    await page.locator('.md-dd-pop .md-dd-opt', { hasText: 'Roof squares' }).click();
    await page.waitForFunction(() => window.calls.some(([kind, , method, body]) => kind === 'materials-request' && method === 'PUT' && body?.settings?.materials?.rules?.[1]?.terms?.[1]?.measurement === 'roof.squares'));
    await page.locator('[data-md-work="install"]').click();
    await page.waitForFunction(() => window.calls.some(([kind, , method, body]) => kind === 'materials-request' && method === 'PUT' && body?.settings?.labor?.items?.some((row) => row.item === 'install' && row.enabled)));
    await assertFonts(page, '.fmaf-overlay');
    await shot(page, 'modal-1600-calculations');

    // Resource categories: the tab's columns, renamed and added through the tab's own writers.
    await page.locator('[data-mts-tab="categories"]').click();
    assert.deepEqual(await visiblePane(page), ['categories']);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-mts-cat]')].map((row) => row.dataset.mtsCat)), ['material', 'labor', 'equipment']);
    assert.equal(await page.locator('[data-mts-cat] [data-mts-cat-remove]').count(), 0, 'the built-in columns cannot be removed');
    await page.locator('[data-mts-cat-add] input').fill('Dumpsters');
    await page.locator('[data-mts-cat-add] button').click();
    await page.waitForFunction(() => window.calls.some(([kind, name]) => kind === 'type-create' && name === 'Dumpsters'));
    await page.locator('.mts-cat:has([data-mts-cat-remove]) .mts-cat-name').waitFor();
    assert.equal(await page.locator('.mts-cat:has([data-mts-cat-remove]) .mts-cat-name').inputValue(), 'Dumpsters');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-mt-category-name]')].some((input) => input.value === 'Dumpsters'));
    const rename = page.locator('[data-mts-cat="labor"] .mts-cat-name');
    await rename.fill('Install');
    await rename.press('Tab');
    await page.waitForFunction(() => window.calls.some(([kind, id, name]) => kind === 'type-patch' && id === 'labor' && name === 'Install'));
    await page.locator('[data-mts-cat="material"] [data-mts-cat-source="pricebook"]').click();
    await page.waitForFunction(() => window.calls.some(([kind, id, , sources]) => kind === 'type-patch' && id === 'material' && Array.isArray(sources) && !sources.includes('pricebook')));

    // The arrow keys move between sub-tabs; panels stay mounted while the modal is open.
    await page.locator('[data-mts-tab="categories"]').focus();
    await page.keyboard.press('Home');
    assert.equal(await selectedTab(page), 'pricebook');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await selectedTab(page), 'workforce');
    assert.equal((await page.evaluate(() => window.calls)).filter(([kind]) => kind === 'pricebook-mount').length, 1);

    // Escape closes it and unmounts the panels with the agent.
    await page.keyboard.press('Escape');
    await page.locator('.fmaf-overlay').waitFor({ state: 'detached' });
    calls = await page.evaluate(() => window.calls);
    assert.ok(calls.some(([kind]) => kind === 'pricebook-destroy'));
    assert.equal(await page.evaluate(() => window.FirstMateMaterialsSettings.isOpen()), false);
    await gear.click();
    await page.locator('.fmaf-overlay.is-open [data-mts-shell="widget"]').waitFor();
    await page.locator('[data-fmaf-close]').click();
    await page.locator('.fmaf-overlay').waitFor({ state: 'detached' });

    // At 1280x800 the modal still fills its window beside the agent.
    if (shots) {
      await page.setViewportSize({ width: 1280, height: 800 });
      for (const tab of ['pricebook', 'suppliers', 'calculations']) {
        await gear.click();
        await page.locator('.fmaf-overlay.is-open [data-mts-shell="widget"]').waitFor();
        await page.locator(`[data-mts-tab="${tab}"]`).click();
        await page.waitForTimeout(500);
        await shot(page, `modal-1280-${tab}`);
        await page.keyboard.press('Escape');
        await page.locator('.fmaf-overlay').waitFor({ state: 'detached' });
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

test('on a phone Operations settings is one chat: the back arrow and title, the settings as its pane, the footer bar aside (GP-375)', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    // Pixel 7's viewport (the fixture page has no viewport meta, so not isMobile: that would lay it out 980px wide).
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true });
    const errors = await stub(page, server.address().port);
    await openTab(page);
    await page.locator('[data-mt-materials-settings]').click();
    await page.locator('.fmaf.is-phone').waitFor();
    await page.locator('.fmaf.is-phone [data-mts-shell="widget"]').waitFor();
    // The agentic phone header: a back arrow and the title, no X, no Agent switch; the chat / settings toggle.
    assert.equal(await page.locator('[data-fmaf-back]').isVisible(), true);
    assert.equal((await page.textContent('[data-fmaf-title]')).trim(), 'Operations settings');
    for (const hidden of ['[data-fmaf-close]', '[data-fmaf-agent-toggle]', '.fmaf-chips', '[data-mts-close]']) assert.equal(await page.locator(hidden).first().isVisible(), false, `${hidden} is not on a phone`);
    assert.equal(await page.locator('[data-fmaf-toggle]').isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.fmafPhone), 'open', 'the project window footer bar steps aside');
    // The settings open as the pane (what the gear was pressed for), over the one chat; the message box stays under it.
    await page.waitForFunction(() => document.querySelector('.fmaf.is-phone').dataset.view === 'pane');
    await page.locator('[data-stub-pricebook]').waitFor();
    // After the pane's grow (0.42 s): most of the screen, with the mini chat (the newest reply) and the message box under it.
    await page.locator('.fma-msg.assistant', { hasText: 'I can help with your price book' }).waitFor();
    await page.waitForTimeout(700);
    const pane = await page.locator('.fmaf-content').boundingBox();
    const compose = await page.locator('.fma-ws-compose').boundingBox();
    const reply = await page.locator('.fma-msg.assistant', { hasText: 'I can help with your price book' }).boundingBox();
    assert.ok(pane.width >= 400 && pane.height > 400 && compose.y >= pane.y + pane.height - 2, `pane ${JSON.stringify(pane)}, compose ${JSON.stringify(compose)}`);
    assert.ok(reply.y >= pane.y + pane.height - 24 && reply.y + reply.height <= compose.y + 2, `the newest reply shows under the pane: ${JSON.stringify(reply)}`);
    await page.locator('[data-mts-tab="calculations"]').click();
    await page.locator('[data-mts-pane="calculations"] [data-md-rule="0"]').waitFor();
    // The toggle goes to the chat and back; the phone's back steps from the pane to the chat before it leaves.
    await page.locator('[data-fmaf-view="chat"]').click();
    await page.waitForFunction(() => document.querySelector('.fmaf.is-phone').dataset.view === 'chat');
    await page.locator('.fma-msg.assistant', { hasText: 'I can help with your price book' }).waitFor();
    await page.locator('[data-fmaf-view="pane"]').click();
    await page.waitForFunction(() => document.querySelector('.fmaf.is-phone').dataset.view === 'pane');
    await shot(page, 'phone-412-calculations');
    // The header's back arrow leaves the settings.
    await page.locator('[data-fmaf-back]').click();
    await page.locator('.fmaf-overlay').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.fmafPhone), undefined);
    assert.equal(await page.evaluate(() => window.FirstMateMaterialsSettings.isOpen()), false);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// GP-624: on a page with AppChrome (the portal, a project window) the gear opens the settings in the one shared settings
// window over the tab: its title and X in the window's bar, the sub-tabs (with the agent beside them) in its body.
test('the gear opens Operations settings in the shared settings window, with the agent and without; the tab stays under it', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [width, height, assistant] of [[1600, 1000, true], [1280, 800, false], [412, 915, false], [412, 915, true]]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600 });
      const errors = await stub(page, server.address().port, { chrome: true, assistant, supplierTools: 'none', flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', ...(assistant ? ['apps.assistant'] : [])] });
      await openTab(page);
      const gear = page.locator('[data-mt-materials-settings]');
      await gear.click();
      await page.locator(`.fm-settings-modal [data-mts-shell="${assistant ? 'widget' : 'window'}"]`).waitFor();
      assert.equal((await page.textContent('.fm-settings-modal-title')).trim(), 'Operations settings');
      assert.equal(await page.locator('.mts-overlay, .fmaf-overlay, [data-mts-close]').count(), 0, 'no window of its own and no second X');
      assert.equal(await page.locator('#main [data-mt-materials-settings]').count(), 1, 'the tab stays under the window');
      if (assistant && width > 600) {
        await page.locator('.fm-settings-modal .fma-msg.assistant', { hasText: 'I can help with your price book' }).waitFor();
        assert.equal(await page.locator('.fm-settings-modal [data-fmaf-title]').isVisible(), false, 'the window has the title');
        const agentBox = await page.locator('.fmaf-ws > .fma-ws-chat').boundingBox();
        const settingsBox = await page.locator('[data-mts-shell="widget"]').boundingBox();
        assert.ok(agentBox.x > settingsBox.x + settingsBox.width - 2, 'the agent is on the right of the settings');
      }
      await page.locator('[data-mts-tab="calculations"]').click();
      await page.locator('[data-mts-pane="calculations"] [data-md-rule="0"]').waitFor();
      // Nothing runs off the window, and the sub-tabs fill its body.
      const fits = await page.evaluate(() => { const box = document.querySelector('.fm-settings-modal').getBoundingClientRect(); const shell = document.querySelector('.fm-settings-modal .mts-shell').getBoundingClientRect(); return shell.left >= box.left - 1 && shell.right <= box.right + 1 && shell.bottom <= box.bottom + 1 && shell.height > box.height * 0.6; });
      assert.ok(fits, `the settings fill the window at ${width}x${height}`);
      await shot(page, `window-${width}-${assistant ? 'agent' : 'alone'}-calculations`);
      // A calculation's dropdown closes on Escape before the window does.
      await page.locator('[data-md-rule="1"] [data-md-dd="product"]').click();
      await page.locator('.md-dd-pop').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.md-dd-pop').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.fm-settings-modal').count(), 1, 'Escape closed the dropdown, not the window');
      await page.locator('[data-settings-modal-close]').click();
      await page.locator('.fm-settings-modal').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.FirstMateMaterialsSettings.isOpen()), false);
      // Order › Suppliers opens the window on Suppliers, and its onClose runs when it closes.
      await page.evaluate(() => { window.__settingsClosed = 0; window.FirstMateMaterialsSettings.open({ orgId: 'org', projectId: 'p1', section: 'suppliers', onClose: () => { window.__settingsClosed += 1; } }); });
      await page.locator('.fm-settings-modal [data-mts-tab="suppliers"][aria-selected="true"]').waitFor();
      // On a phone with the agent, Escape first steps back from the settings pane to the chat, as the phone's back does.
      if (assistant && width < 600) {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('.fmaf.is-phone')?.dataset.view === 'chat');
        assert.equal(await page.locator('.fm-settings-modal').count(), 1);
      }
      await page.keyboard.press('Escape');
      await page.locator('.fm-settings-modal').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.__settingsClosed), 1);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); server.close(); }
});

test('Settings › Material calculations mounts only Calculations and Resource categories inline, with the agent', async () => {
  const company = await readFile(new URL('../../libraries/apps/settings/company.js', import.meta.url), 'utf8');
  // The section is declared once, gated by the same checks, and mounts the shared shell.
  assert.match(company, /const canMaterials = \(window\.FirstMateMaterialsSettings\?\.sections\?\.\(\{ surface:'settings' \}\) \|\| \[\]\)\.length > 0;/);
  assert.match(company, /\{ id:'materials', group:'work', many:true, allowed:canMaterials, icon:'fas fa-boxes-stacked', title:\(globalThis\.PlatformLanguage\?\.text\("settings","material_calculations_section","Material calculations"\)/, 'GP-73: the section is Material calculations');
  assert.match(company, /FirstMateMaterialsSettings\?\.mountInline\?\.\(host, \{ orgId:\(\) => currentOrgId\(\)/);
  assert.match(company, /FirstMateSupplierSettings\.mount\(suppliersPane, \{ orgId:\(\) => currentOrgId\(\),/, 'Settings › Pricebook › Suppliers passes the organization id, not the function');
  // GP-73: Equipment is not a Settings section (it is the Equipment app), and Crews links land on People › Groups.
  assert.match(company, /\n\s*const canEquipment = false;/);
  assert.match(company, /if \(normalized\.sub === 'crews'\) \{ normalized\.sub = 'people';/);
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [width, height] of [[1600, 1000], [1280, 800]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = await stub(page, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.assistant', 'apps.equipment', 'apps.crew'] });
      await page.evaluate(() => { window.FirstMateEmbeddableApps.mount = async () => ({}); });
      // The price book, its suppliers, equipment and crews have Settings pages of their own (GP-73).
      assert.deepEqual(await page.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), ['calculations', 'categories']);
      assert.deepEqual(await page.evaluate(() => window.FirstMateMaterialsSettings.sections({ categories: {}, projectId: 'p1' })), ['pricebook', 'suppliers', 'calculations', 'categories', 'equipment', 'workforce']);
      await page.evaluate(() => { document.getElementById('rOverlay').style.display = 'none'; window.inline = window.FirstMateMaterialsSettings.mountInline(document.getElementById('settingsPane'), { orgId: () => 'org' }); });
      await page.locator('[data-mts-shell="settings"] [data-mts-pane="calculations"] [data-md-rule="0"]').waitFor();
      assert.deepEqual(await tabIds(page), ['calculations', 'categories']);
      assert.equal(await page.locator('[data-mts-shell="settings"] [data-stub-pricebook]').count(), 0);
      assert.equal(await page.locator('[data-mts-shell="settings"] [data-mts-close]').count(), 0, 'no close button inside Settings');
      assert.equal(await page.locator('[data-mts-shell="settings"] h2:visible').count(), 0, 'the Settings heading names it');
      assert.equal(await page.locator('[data-mts-shell="settings"] [data-fmaf-close]:visible').count(), 0, 'the flow has no close X in Settings');
      // The agentic flow in the page: the conversation on the right of the settings.
      await page.locator('[data-mts-shell="settings"] .fmaf-ws .fma-msg.assistant').first().waitFor();
      assert.equal(await page.locator('[data-mts-shell="settings"] > .fmaf.is-host').count(), 1);
      const shell = await page.locator('[data-mts-shell="settings"]').boundingBox();
      assert.ok(shell.y + shell.height <= height && shell.y + shell.height >= height - 40, `the page fills the window: ${JSON.stringify(shell)}`);
      await assertFonts(page, '[data-mts-shell="settings"]');
      await assertIcons(page);
      await shot(page, `settings-${width}-calculations`);
      // Resource categories in Settings write the organization's resource types directly.
      await page.locator('[data-mts-tab="categories"]').click();
      await page.locator('[data-mts-cat="labor"]').waitFor();
      const rename = page.locator('[data-mts-cat="labor"] .mts-cat-name');
      await rename.fill('Install');
      await rename.press('Tab');
      await page.waitForFunction(() => window.calls.some(([kind, id, name, , org]) => kind === 'type-patch' && id === 'labor' && name === 'Install' && org === 'org'));
      await page.locator('[data-mts-cat-add] input').fill('Dumpsters');
      await page.locator('[data-mts-cat-add] button').click();
      await page.waitForFunction(() => window.calls.some(([kind, name, org]) => kind === 'type-create' && name === 'Dumpsters' && org === 'org'));
      await shot(page, `settings-${width}-categories`);
      await page.evaluate(() => window.inline.destroy());
      assert.equal(await page.locator('[data-mts-shell]').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); server.close(); }
});

test('sub-tabs follow the organization features and the person; with none allowed there is no gear and no section', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const errors = await stub(page, server.address().port, { flags: ['platform.materials'], supplierTools: 'none', assistant: false });
    await openTab(page);
    await page.locator('[data-mt-materials-settings]').click();
    await page.locator('.mts-overlay.is-open').waitFor();
    assert.deepEqual(await tabIds(page), ['categories', 'workforce'], 'no price book, suppliers or calculations without their features');
    assert.equal(await page.locator('[data-mts-agent-toggle]').count(), 0, 'no agent without the assistant');
    await page.locator('[data-mts-close]').click();
    await page.locator('.mts-overlay').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);

    // Resource categories is an organization switch (materials.resource_categories); off, the sub-tab is gone.
    const mvp = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(mvp, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials'], off: ['materials.resource_categories'], supplierTools: 'none', assistant: false });
    assert.deepEqual(await mvp.evaluate(() => window.FirstMateMaterialsSettings.sections({ categories: {} })), ['pricebook', 'suppliers', 'calculations']);
    assert.deepEqual(await mvp.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), ['calculations']);
    const onlyCategories = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(onlyCategories, server.address().port, { flags: ['platform.materials'], off: ['materials.resource_categories'], supplierTools: 'none', assistant: false });
    assert.deepEqual(await onlyCategories.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), [], 'no Settings section when nothing is allowed');
    // The price book alone is Settings › Pricebook, not a Material calculations section (GP-73).
    const onlyPricebook = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(onlyPricebook, server.address().port, { flags: ['platform.pricebook', 'platform.materials'], off: ['materials.resource_categories', 'apps.firstmeasure'], supplierTools: 'none', assistant: false });
    assert.deepEqual(await onlyPricebook.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), []);
    // FM-394: the settings belong to the Materials app. A FirstMeasure organization without it (every customer today) has
    // no Materials section, though the price book is on (nor Reports › Default materials and labor: the next test).
    const noApp = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(noApp, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'apps.assistant'], off: ['platform.materials'], supplierTools: 'none', assistant: false });
    assert.deepEqual(await noApp.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), [], 'no Settings › Materials without the Materials app');
    assert.equal(await noApp.evaluate(() => window.FirstMateMaterialsSettings.mountInline(document.getElementById('settingsPane'), { orgId: () => 'org' })), null);

    const denied = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(denied, server.address().port, { perms: false, supplierTools: 'none' });
    await openTab(denied);
    await denied.locator('.mt-workspace-actions').waitFor();
    assert.equal(await denied.locator('[data-mt-materials-settings]').count(), 0);
    assert.deepEqual(await denied.evaluate(() => window.FirstMateMaterialsSettings.sections({ categories: {} })), []);
    assert.equal(await denied.evaluate(() => window.FirstMateMaterialsSettings.mountInline(document.getElementById('settingsPane'), { orgId: 'org' })), null);
  } finally { await browser.close(); server.close(); }
});

// GP-15: the Equipment tab is a sub-tab of Operations settings, with the Equipment app on and a fleet permission. It
// mounts the tab itself, keeping its view to itself (params.routed false), and goes when the settings close.
test('Operations settings shows the Equipment tab as a sub-tab while the Equipment app is on', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const errors = await stub(page, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.equipment'], supplierTools: 'none', assistant: false });
    assert.deepEqual(await page.evaluate(() => window.FirstMateMaterialsSettings.sections({ categories: {} })), ['pricebook', 'suppliers', 'calculations', 'categories'], 'no Equipment where the app runtime cannot mount it');
    await page.evaluate(() => {
      window.mounted = []; window.destroyed = 0;
      window.FirstMateEmbeddableApps.mount = async (host, id, context) => { mounted.push({ id, surface: context.surface, params: context.params }); host.innerHTML = '<div data-stub-equipment>Fleet</div>'; return { destroy(){ destroyed++; } }; };
    });
    await openTab(page);
    await page.locator('[data-mt-materials-settings]').click();
    await page.locator('.mts-overlay.is-open').waitFor();
    assert.deepEqual(await tabIds(page), ['pricebook', 'suppliers', 'calculations', 'categories', 'equipment', 'workforce']);
    assert.equal(await page.locator('#mtsTitle').innerText(), 'Operations settings');
    await page.locator('[data-mts-tab="equipment"]').click();
    await page.locator('[data-mts-pane="equipment"] [data-stub-equipment]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mounted), [{ id: 'portal.equipment', surface: 'portal_tab', params: { routed: false } }]);
    await assertFonts(page, '.mts-shell');
    await page.locator('[data-mts-close]').click();
    await page.locator('.mts-overlay').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.destroyed), 1);
    assert.deepEqual(errors, []);
    // Without the app, or without a fleet permission, there is no Equipment sub-tab.
    const off = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await stub(off, server.address().port, { flags: ['platform.materials'], off: ['apps.equipment'], supplierTools: 'none', assistant: false });
    await off.evaluate(() => { window.FirstMateEmbeddableApps.mount = async () => ({}); });
    assert.deepEqual(await off.evaluate(() => window.FirstMateMaterialsSettings.sections({ surface: 'settings' })), ['categories']);
  } finally { await browser.close(); server.close(); }
});

// GP-73: in a project's Operations settings, Suppliers, Equipment and Crews and Subcontractors play their setup until the
// organization has done it (operations.setup.status), and are their settings page once it is done. The setup plays in the
// sub-tab's pane, not over the modal (GP-78), and closing the modal ends it.
test('Operations settings plays a sub-tab\'s setup until it is done, then shows its settings', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const errors = await stub(page, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.equipment', 'apps.crew'], supplierTools: 'none', assistant: false });
    await page.evaluate(() => {
      window.STATUS = { suppliers: { complete: false }, equipment: { complete: true }, workforce: { complete: false } };
      window.played = []; window.mounted = [];
      // The first workforce setup is closed without finishing; the second finishes. The first supplier setup ends as
      // completed with nothing saved (as Operations' equipment setup does when its inner setup is closed, FM-619).
      let workforcePlays = 0, supplierPlays = 0;
      window.FirstMateGuides = { play: async (id, options) => {
        window.played.push({ id, replay: options?.replay, force: options?.force, pane: options?.container?.dataset?.mtsPane || '', signal: !!options?.signal, hidden: document.querySelector('.mts-overlay')?.style.visibility === 'hidden' });
        if (window.holdNext) { window.holdNext = false; return new Promise((resolve) => options.signal.addEventListener('abort', () => { window.aborted = id; resolve({ status: 'ended' }); })); }
        // The price book setup was skipped before (GP-230): the runtime answers `done` without playing it.
        if (id === 'materials.pricebook_setup.roofing') return { status: window.pricebookSetupDone ? 'done' : 'dismissed' };
        if (id === 'operations.workforce.setup' && !workforcePlays++) return { status: 'dismissed' };
        if (id === 'operations.suppliers.setup' && !supplierPlays++) return { status: 'completed' };
        if (id === 'operations.suppliers.setup') window.STATUS.suppliers = { complete: true };
        if (id === 'operations.workforce.setup') window.STATUS.workforce = { complete: true };
        return { status: 'completed' };
      } };
      window.PlatformAPI.publication.invoke = async (org, action, target, input, options) => {
        window.calls.push(['invoke', action, target.scope, target.projectId, !!options?.idempotencyKey]);
        if (action === 'operations.setup.status') return { value: { scope_ready: false, setup: JSON.parse(JSON.stringify(window.STATUS)) } };
        return { value: { started: true } };
      };
      window.PlatformAPI.publication.read = async (org, input) => input?.provider === 'workforce-setup'
        ? { value: window.STATUS.workforce.complete ? { profile: { services: [{ id: 'roof', label: 'Roofing' }] }, assignees: [{ kind: 'resource_group', ref: { id: 'g1' }, name: 'Alpha crew', service_ids: ['roof'], members: 3, pay: null }] } : {} }
        : { status: 'missing' };
      window.FirstMateEmbeddableApps.mount = async (host, id) => { window.mounted.push(id); host.innerHTML = '<div data-stub-equipment>Fleet</div>'; return { destroy(){} }; };
    });
    await openTab(page);
    await page.locator('[data-mt-materials-settings]').click();
    await page.locator('.mts-overlay.is-open').waitFor();
    assert.deepEqual(await tabIds(page), ['pricebook', 'suppliers', 'calculations', 'categories', 'equipment', 'workforce']);
    assert.equal(await page.locator('[data-mts-tab="workforce"]').innerText(), 'Crews and Subcontractors');
    // The price book plays the price book setup once, in its pane, only while it is still to do (no replay, no force:
    // GP-230, Operations' own setup sets no prices), and after it, skipped here, is the price book.
    await page.locator('[data-stub-pricebook]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.played), [{ id: 'materials.pricebook_setup.roofing', replay: undefined, force: undefined, pane: 'pricebook', signal: true, hidden: false }]);
    assert.equal(await page.locator('[data-mts-pane="pricebook"] [data-mts-setup]').count(), 0, 'no offer page: a skipped price book setup is not asked again here');
    assert.ok((await page.evaluate(() => window.calls.filter(([kind]) => kind === 'invoke'))).length === 0, 'the price book reads no setup checklist');
    await page.evaluate(() => { window.played = []; });

    // Suppliers: not set up, so opening it plays the supplier setup in its pane, the modal still showing (GP-78). It ended with nothing saved, so
    // the pane offers it again; finished, it is the editor.
    await page.locator('[data-mts-tab="suppliers"]').click();
    const supplierStart = page.locator('[data-mts-pane="suppliers"] [data-mts-setup="suppliers"] [data-mts-setup-start]');
    await supplierStart.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-mts-setup-start]:disabled'));
    assert.deepEqual(await page.evaluate(() => window.played), [{ id: 'operations.suppliers.setup', replay: true, force: true, pane: 'suppliers', signal: true, hidden: false }]);
    assert.equal(await page.locator('[data-mts-pane="suppliers"] [data-mts-supplier-panel] .sup').count(), 0, 'no settings before the setup is done');
    await supplierStart.click();
    await page.locator('[data-mts-pane="suppliers"] [data-mts-supplier-panel] .sup').waitFor();
    assert.equal((await page.evaluate(() => window.played)).length, 2);
    assert.equal(await page.evaluate(() => document.querySelector('.mts-overlay').style.visibility), '', 'the modal shows again');
    assert.equal(await page.locator('[data-mts-pane="suppliers"] [data-mts-setup]').count(), 0);
    let calls = await page.evaluate(() => window.calls.filter(([kind]) => kind === 'invoke'));
    assert.ok(calls.length >= 1 && calls.every(([, action, scope, projectId]) => action === 'operations.setup.status' && scope === 'project' && projectId === 'p1'), JSON.stringify(calls));

    // Equipment is set up already: its settings at once, no setup.
    await page.locator('[data-mts-tab="equipment"]').click();
    await page.locator('[data-mts-pane="equipment"] [data-stub-equipment]').waitFor();
    assert.equal((await page.evaluate(() => window.played)).length, 2);

    // Crews and Subcontractors: the setup starts the workforce app first; closed unfinished, the pane offers it again.
    await page.locator('[data-mts-tab="workforce"]').click();
    const start = page.locator('[data-mts-pane="workforce"] [data-mts-setup="workforce"] [data-mts-setup-start]');
    await start.waitFor();
    await page.waitForFunction(() => window.played.length === 3);
    await page.waitForFunction(() => !document.querySelector('[data-mts-pane="workforce"] [data-mts-setup-start]:disabled'));
    assert.equal(await page.locator('[data-mts-pane="workforce"] [data-mts-workforce]').count(), 0, 'no settings before the setup is done');
    calls = await page.evaluate(() => window.calls.filter(([kind]) => kind === 'invoke').map(([, action, , , keyed]) => [action, keyed]));
    assert.ok(calls.some(([action, keyed]) => action === 'operations.workforce.setup.start' && keyed), 'the workforce setup starts with a key of its own');
    await assertFonts(page, '.mts-shell');
    await shot(page, 'modal-setup-workforce');
    await start.click();
    await page.locator('[data-mts-pane="workforce"] [data-mts-wf="resource_group:g1"]').waitFor();
    assert.deepEqual((await page.evaluate(() => window.played)).map((row) => [row.id, row.pane, row.hidden]), [['operations.suppliers.setup', 'suppliers', false], ['operations.suppliers.setup', 'suppliers', false], ['operations.workforce.setup', 'workforce', false], ['operations.workforce.setup', 'workforce', false]]);
    assert.equal(await page.locator('[data-mts-pane="workforce"] [data-mts-setup]').count(), 0);
    // Change in the setup: it plays in the pane too; closing the modal while it plays ends it.
    await page.evaluate(() => { window.holdNext = true; });
    await page.locator('[data-mts-wf-setup]').click();
    await page.waitForFunction(() => window.played.length === 5);
    assert.deepEqual(await page.evaluate(() => [window.played[4].pane, window.played[4].hidden]), ['workforce', false]);
    await page.locator('[data-mts-close]').click();
    await page.locator('.mts-overlay').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.aborted), 'operations.workforce.setup');

    // Settings has no project and none of these sub-tabs: it never reads the setup checklist.
    const before = await page.evaluate(() => window.calls.length);
    await page.evaluate(() => { window.inline = window.FirstMateMaterialsSettings.mountInline(document.getElementById('settingsPane'), { orgId: () => 'org' }); });
    await page.locator('[data-mts-shell="settings"] [data-mts-pane="calculations"] [data-md-rule="0"]').waitFor();
    assert.equal(await page.evaluate((before) => window.calls.slice(before).filter(([kind]) => kind === 'invoke').length, before), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// GP-254: Start setup is never disabled, and a setup still playing in the sub-tab the person left (the price book's,
// which plays when the window opens) ends there, so it no longer holds back the setup of the sub-tab they went to.
test('Operations settings: leaving a sub-tab ends its setup, and Start setup is never disabled', async () => {
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const errors = await stub(page, server.address().port, { flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.crew'], supplierTools: 'none', assistant: false });
    await page.evaluate(() => {
      window.STATUS = { suppliers: { complete: true }, equipment: { complete: true }, workforce: { complete: false } };
      window.played = []; window.aborted = [];
      // Every setup plays until whoever started it takes it away (the runtime plays one at a time for the page).
      window.FirstMateGuides = { play: async (id, options) => {
        window.played.push({ id, pane: options?.container?.dataset?.mtsPane || '' });
        return new Promise((resolve) => options.signal.addEventListener('abort', () => { window.aborted.push(id); resolve({ status: 'ended' }); }));
      } };
      window.PlatformAPI.publication.invoke = async (org, action) => action === 'operations.setup.status' ? { value: { setup: JSON.parse(JSON.stringify(window.STATUS)) } } : { value: { started: true } };
    });
    await openTab(page);
    await page.locator('[data-mt-materials-settings]').click();
    await page.locator('.mts-overlay.is-open').waitFor();
    await page.waitForFunction(() => window.played.length === 1);
    assert.deepEqual(await page.evaluate(() => window.played[0]), { id: 'materials.pricebook_setup.roofing', pane: 'pricebook' });

    // Crews and Subcontractors: the price book's setup ends as the person leaves it, and the workforce setup plays.
    await page.locator('[data-mts-tab="workforce"]').click();
    await page.waitForFunction(() => window.played.length === 2);
    assert.deepEqual(await page.evaluate(() => window.aborted), ['materials.pricebook_setup.roofing']);
    assert.deepEqual(await page.evaluate(() => window.played[1]), { id: 'operations.workforce.setup', pane: 'workforce' });
    const start = page.locator('[data-mts-pane="workforce"] [data-mts-setup-start]');
    await start.waitFor();
    assert.equal(await start.isDisabled(), false, 'Start setup is not disabled while its setup plays');
    await start.click();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.played.length), 2, 'a press while it plays does not start it twice');

    // Leaving it ends it too; back on the sub-tab, Start setup plays it again.
    await page.locator('[data-mts-tab="calculations"]').click();
    await page.waitForFunction(() => window.aborted.length === 2);
    assert.equal(await page.evaluate(() => window.aborted[1]), 'operations.workforce.setup');
    await page.locator('[data-mts-tab="workforce"]').click();
    await page.locator('[data-mts-pane="workforce"] [data-mts-setup-start]').waitFor();
    assert.equal(await page.locator('[data-mts-setup-start]:disabled').count(), 0);
    await page.locator('[data-mts-pane="workforce"] [data-mts-setup-start]').click();
    await page.waitForFunction(() => window.played.length === 3);
    assert.equal(await page.evaluate(() => window.played[2].id), 'operations.workforce.setup');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// FM-394: Calculations is also Settings › Reports › Default materials and labor (company.js). It belongs to the Materials
// app too: without platform.materials (every customer today) the Reports pane has no such sub-tab and settings search
// finds none of it. This runs company.js's own Reports pane code and the real settings search over the shipped index.
const companySource = (await readFile(new URL('libraries/apps/settings/company.js', publicRoot), 'utf8')).replaceAll('\r\n', '\n');
const reportDefaultsGate = companySource.match(/\n\s*(const canReportDefaults = [^\n]+)/)?.[1];
const reportsPane = companySource.slice(companySource.indexOf('    // **** Reports pane ----'), companySource.indexOf('    // **** Billing pane ----'));

test('Settings › Reports shows Default materials and labor, and search finds it, only with the Materials app', async () => {
  assert.ok(reportDefaultsGate, 'company.js declares canReportDefaults');
  assert.match(reportsPane, /\$\{canReportDefaults \? `[\s\S]*data-rp-subtab="defaults"[\s\S]*` : ''\}/, 'the sub-tab renders only behind canReportDefaults');
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const open = async (materials) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate((materials) => {
      const flags = ['apps.firstmeasure', 'platform.pricebook', ...(materials ? ['platform.materials'] : [])];
      window.Portal = { util: { hasPerm: () => true }, navigation: { navigate(){} },
        appFlags: { current: () => ({}), has: (group, flag) => flags.includes(`${group}.${flag}`), value: (group, flag, fallback) => flags.includes(`${group}.${flag}`) || fallback } };
      window.FirstMateMeasurementDefaults = { mount(host){ host.textContent = 'Calculations editor'; } };
    }, materials);
    for (const file of ['settings/search-index.js', 'settings/search.js', 'materials/settings.js']) await page.addScriptTag({ url: `/libraries/apps/${file}?v=test` });
    await page.evaluate(({ gate, pane, materials }) => {
      document.getElementById('settingsPane').innerHTML = '<div id="paneReports"></div>';
      const appFlag = (group, flag) => group === 'apps' ? flag === 'firstmeasure' : group === 'platform' && (flag === 'pricebook' || (materials && flag === 'materials'));
      const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      new Function('canReports', 'appFlag', 'paneReports', 'escapeHtml', 'settingsText', 'currentOrgId', 'showToast', `${gate}\n${pane}`)(
        true, appFlag, document.getElementById('paneReports'), escapeHtml, (key, fallback) => fallback, () => 'org', () => {});
    }, { gate: reportDefaultsGate, pane: reportsPane, materials });
    return { page, errors };
  };
  // What settings search offers in Reports for this text, from the generated index (the Calculations editor's own
  // controls included), for the Settings sidebar and the top bar alike.
  const found = (page, query) => page.evaluate((query) => window.FirstMateSettingsSearch.search(query, { sections: ['reports'] })
    .filter((item) => item.view === 'defaults' || item.source === 'libraries/apps/settings/measurement-defaults.js'
      || [item.title, item.destinationTitle, ...(item.matchLabels || [])].some((label) => /default (materials|labor)/i.test(label)))
    .map((item) => item.destinationTitle || item.title), query);
  try {
    const off = await open(false);
    assert.equal(await off.page.locator('[data-rp-subtab]').count(), 0, 'no Report settings / Default materials and labor tabs');
    assert.equal(await off.page.locator('[data-rp-subpane="defaults"]').count(), 0);
    assert.equal(await off.page.getByText('Default materials and labor').count(), 0);
    assert.equal(await off.page.locator('[data-rp-subpane="report"] #rpToggles').count(), 1, 'the report settings are still there');
    for (const query of ['Default materials and labor', 'Default materials', 'Default labor']) assert.deepEqual(await found(off.page, query), [], `search "${query}" finds nothing`);
    assert.ok((await off.page.evaluate(() => window.FirstMateSettingsSearch.search('Customer info', { sections: ['reports'] }))).length > 0, 'other report settings are still found');
    assert.deepEqual(off.errors, []);

    const on = await open(true);
    assert.deepEqual(await on.page.locator('[data-rp-subtab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.rpSubtab)), ['report', 'defaults']);
    await on.page.locator('[data-rp-subtab="defaults"]').click();
    assert.equal(await on.page.locator('[data-rp-subpane="defaults"]').innerText(), 'Calculations editor');
    assert.equal(await on.page.locator('[data-rp-subpane="report"]').isHidden(), true);
    assert.ok((await found(on.page, 'Default materials and labor')).length > 0, 'search finds it with the Materials app');
    // GP-73: Settings search finds Material calculations and its sub-tabs, not the ones only a project's Operations
    // settings show (the price book and suppliers are found in Pricebook).
    const materials = (query) => on.page.evaluate((query) => window.FirstMateSettingsSearch.search(query, { sections: ['materials'] }).map((item) => item.title), query);
    assert.ok((await materials('Material calculations')).includes('Material calculations'), 'the section is found by its name');
    assert.ok((await materials('Resource categories')).includes('Resource categories'));
    for (const query of ['Equipment', 'Crews and Subcontractors', 'Suppliers, locations and delivery', 'Operations settings']) assert.deepEqual(await materials(query), [], `search "${query}" finds nothing in Material calculations`);
    assert.deepEqual(on.errors, []);
  } finally { await browser.close(); server.close(); }
});
