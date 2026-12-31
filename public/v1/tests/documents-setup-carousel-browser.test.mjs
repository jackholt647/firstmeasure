// FM-608: the document setup's style carousel (guided-experiences/documents-setup.js, part `style`). A mouse drag turns
// it as a finger does, a short drag springs back, the card going round comes in from beyond its new side (a copy leaves
// past the old one), the style in the middle opens full screen and Escape (the step's escape()) closes that first, and
// the step asks the sheet to float its Back and Done over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const lib = (name) => readFile(new URL('../../libraries/' + name, import.meta.url), 'utf8');
// The choice row every setup shares (GP-46), from the setup player; the player injects it before a step mounts.
const choiceCss = async () => (await lib('flows/blocks/core.js')).match(/const choiceCss = `([\s\S]*?)`;/)[1];

test('the style carousel turns with a mouse drag, slides the wrapping card in and opens a style full screen', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div class="gxs"><div class="gxs-step" style="height:760px;display:flex;flex-direction:column;padding:24px"><div class="gxs-body" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column"></div></div></div>');
    for (const name of ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js']) await page.addScriptTag({ content: await lib(name) });
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    await page.evaluate(() => {
      const previews = ['thm_clean', 'thm_margin', 'thm_triangles'].map((id) => ({ theme_id: id, name: id, description: `${id} style`, resolved_definition: FMDocModel.createDocument({ kind: 'document' }), widget_data: {}, theme: null, theme_vars: {} }));
      window.chosen = [];
      window.handle = window.__mount(document.querySelector('.gxs-body'), {
        options: { part: 'style' }, selections: { document_kind: 'invoice' }, step: { title: 'Choose your style' },
        L: (key, text) => text, esc: (value) => String(value), change: (patch) => window.chosen.push(patch.theme_id), read: async () => ({ previews })
      });
    });
    await page.waitForSelector('.gxd-card[data-role=center]');
    const roles = () => page.evaluate(() => [...document.querySelectorAll('.gxd-card:not(.gxd-ghost)')].map((card) => `${card.dataset.theme}:${card.dataset.role}`).join(' '));
    assert.equal(await roles(), 'thm_clean:center thm_margin:side thm_triangles:side');
    assert.ok(await page.evaluate(() => document.querySelector('.gxs-step').hasAttribute('data-float-foot')), 'the sheet floats its Back and Done over this step');
    const box = await page.locator('.gxd-card[data-role=center]').boundingBox();
    const drag = async (dx) => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
      for (let i = 1; i <= 10; i += 1) await page.mouse.move(box.x + box.width / 2 + dx * i / 10, box.y + box.height / 2 + 2);
      await page.mouse.up();
    };
    // A short, slow drag springs back.
    await drag(-20); await page.waitForTimeout(600);
    assert.equal(await roles(), 'thm_clean:center thm_margin:side thm_triangles:side');
    // A long drag to the left brings the next style to the middle; the one on the left (Triangles) goes round to the right.
    await drag(-260);
    assert.equal(await page.locator('.gxd-ghost').count(), 1, 'a copy leaves past the left edge while the card comes round');
    const entering = await page.evaluate(() => getComputedStyle(document.querySelector('.gxd-card[data-theme=thm_triangles]:not(.gxd-ghost)')).opacity);
    assert.ok(Number(entering) < 0.5, `the wrapping card fades in from beyond the right (opacity ${entering})`);
    await page.waitForTimeout(700);
    assert.equal(await roles(), 'thm_clean:side thm_margin:center thm_triangles:side');
    assert.equal(await page.locator('.gxd-ghost').count(), 0);
    assert.equal((await page.evaluate(() => window.chosen)).at(-1), 'thm_margin');
    // The drag's click does not also pick the card it ended over.
    assert.equal(await roles(), 'thm_clean:side thm_margin:center thm_triangles:side');
    // Full screen, then Escape closes only that.
    await page.locator('.gxd-card[data-role=center]').hover();
    await page.locator('.gxd-card[data-role=center] .gxd-expand').click();
    assert.equal(await page.locator('.gxd-view').count(), 1);
    assert.match(await page.locator('.gxd-view-bar').textContent(), /thm_margin/);
    await page.locator('.gxd-view [data-view-go="1"]').click();
    assert.match(await page.locator('.gxd-view-bar').textContent(), /thm_triangles/);
    assert.equal(await page.evaluate(() => window.handle.escape()), true);
    assert.equal(await page.locator('.gxd-view').count(), 0);
    assert.equal(await page.evaluate(() => window.handle.escape()), false, 'with nothing open, Escape is the sheet\'s');
    assert.equal(await roles(), 'thm_clean:side thm_margin:side thm_triangles:center');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// FM-614: after the style, the template's wording beside it (part `copy`). The fields are the template's copy, typing
// changes the document on the right at once (the same rewrite the finish saves), a field's text is marked in the
// document while it has focus, and the changes are the setup's `copy` selection.
// GP-13: no lead paragraph; Advanced is offered only where the
// template editor would open; the document carried to the next step starts exactly where it was (not mid-sheet).
// GP-18: the fields are one list, each labelled for what it is ("Title", "Opening", "Option heading").
test('the wording step edits the template copy beside its document', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div class="gxs"><div class="gxs-step" style="height:760px;display:flex;flex-direction:column;padding:24px"><div class="gxs-title-actions"></div><div class="gxs-body" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column"></div></div></div>');
    for (const name of ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js']) await page.addScriptTag({ content: await lib(name) });
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    await page.evaluate(() => {
      const definition = FMDocModel.createDocument({ kind: 'document' });
      const text = (id, words, style) => ({ ...FMDocModel.createNode('text'), id, props: { blocks: [{ id: `${id}_b`, type: 'paragraph', align: 'left', ...(style ? { style_ref: style } : {}), runs: [{ text: words, font: { weight: 700 } }] }] } });
      definition.pages[0].children = [text('nd_title', 'Roof replacement proposal', 'h1'), text('nd_intro', 'Complete tear-off and replacement of the roof at the address above.'), text('nd_option_h', 'What your selected option includes', 'h2'), text('nd_terms_h', 'Terms', 'h2'), text('nd_terms', 'This proposal is valid for 30 days. Work is scheduled once it is signed.')];
      const fields = [
        { node_id: 'nd_title', role: 'title', text: 'Roof replacement proposal' },
        { node_id: 'nd_intro', role: 'text', text: 'Complete tear-off and replacement of the roof at the address above.' },
        { node_id: 'nd_option_h', role: 'heading', text: 'What your selected option includes' },
        { node_id: 'nd_terms_h', role: 'heading', text: 'Terms' },
        { node_id: 'nd_terms', role: 'text', text: 'This proposal is valid for 30 days. Work is scheduled once it is signed.' }
      ];
      window.changes = []; window.reads = []; window.studioOn = true;
      // The template editor's access, as the app runtime answers it.
      window.FirstMateEmbeddableApps = { mount: async () => ({}), getApp: () => null, evaluateAccess: (app) => ({ allowed: app.id === 'documents.studio' && window.studioOn }) };
      window.mountCopy = () => window.__mount(document.querySelector('.gxs-body'), {
        options: { part: 'copy' }, selections: { document_kind: 'invoice', theme_id: 'thm_clean' }, step: { title: 'Check your wording' },
        actions: document.querySelector('.gxs-title-actions'),
        L: (key, text) => text, esc: (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
        change: (patch) => window.changes.push(patch),
        read: async (provider, name, ref) => { window.reads.push([provider, name, ref.args]); return { fields, preview: { theme_id: 'thm_clean', resolved_definition: definition, widget_data: {}, theme: null, theme_vars: {} } }; }
      });
      window.handle = window.mountCopy();
    });
    await page.waitForSelector('[data-copy="nd_terms"]');
    assert.deepEqual(await page.evaluate(() => window.reads[0].slice(0, 2)), ['document-setup', 'copy']);
    assert.equal((await page.evaluate(() => window.reads[0][2])).theme_id, 'thm_clean', 'the wording of the style chosen');
    assert.equal(await page.locator('.gxs-title-actions [data-advanced]').count(), 1, 'Advanced sits beside the step title');
    assert.equal(await page.locator('.gxd-copy-edit > p').count(), 0, 'no lead paragraph: the fields come first');
    // GP-18: one list, no parts; each field says what it is, a heading by its own words.
    assert.equal(await page.locator('.gxd-copy-section, .gxd-copy-name').count(), 0, 'no parts over the fields');
    assert.deepEqual(await page.locator('.gxd-copy-edit label').evaluateAll((labels) => labels.map((label) => label.firstChild.textContent)), ['Title', 'Opening', 'Option heading', 'Terms heading']);
    await page.locator('[data-copy="nd_terms_h"]').fill('Payment terms');
    assert.equal(await page.locator('.gxd-copy-heading').last().evaluate((label) => label.firstChild.textContent), 'Terms heading', 'the label stays put while the heading is typed');
    await page.locator('[data-copy="nd_terms_h"]').fill('Terms');
    assert.equal(await page.locator('[data-copy="nd_title"]').inputValue(), 'Roof replacement proposal');
    const shown = (id) => page.evaluate((node) => document.querySelector(`.gxd-copy-view [data-node-id="${node}"]`)?.textContent.trim(), id);
    await page.waitForFunction(() => document.querySelector('.gxd-copy-view [data-node-id="nd_title"]'));
    assert.equal(await shown('nd_title'), 'Roof replacement proposal');
    await page.locator('[data-copy="nd_title"]').fill('Your new roof');
    await page.locator('[data-copy="nd_terms"]').fill('Valid for 60 days.\n\nDeposit due at signing.');
    await page.waitForFunction(() => document.querySelector('.gxd-copy-view [data-node-id="nd_title"]')?.textContent.includes('Your new roof'));
    const terms = await page.evaluate(() => [...document.querySelector('.gxd-copy-view [data-node-id="nd_terms"]').querySelectorAll('p,div')].map((node) => node.textContent.trim()).filter(Boolean).join(' | '));
    assert.match(terms, /Valid for 60 days\..*Deposit due at signing\./, 'a blank line makes two paragraphs');
    assert.deepEqual((await page.evaluate(() => window.changes)).at(-1).copy, { nd_title: 'Your new roof', nd_terms: 'Valid for 60 days.\n\nDeposit due at signing.' });
    // Typing it back as it was is no change.
    await page.locator('[data-copy="nd_title"]').fill('Roof replacement proposal');
    assert.deepEqual(Object.keys((await page.evaluate(() => window.changes)).at(-1).copy), ['nd_terms']);
    // The field with focus marks its text in the document.
    await page.locator('[data-copy="nd_intro"]').focus();
    assert.equal(await page.locator('.gxd-copy-view [data-node-id="nd_intro"].gxd-copy-mark').count(), 1);
    assert.equal(await page.evaluate(() => window.handle.valid()), true);
    // GP-166: a click on words in the document picks their field, which takes focus and marks them; the document stays
    // where it is. Every field's words can be picked.
    await page.waitForSelector('.gxd-copy-view [data-node-id="nd_terms"].gxd-copy-pick');
    assert.equal(await page.locator('.gxd-copy-view .gxd-copy-pick').count(), 5);
    const docTop = () => page.evaluate(() => document.querySelector('.gxd-copy-view .gxd-doc').scrollTop);
    const before = await docTop();
    const focused = () => page.evaluate(() => document.activeElement?.dataset?.copy || '');
    await page.locator('.gxd-copy-view [data-node-id="nd_terms"]').click();
    assert.equal(await focused(), 'nd_terms');
    assert.deepEqual(await page.locator('.gxd-copy-view .gxd-copy-mark').evaluateAll((nodes) => nodes.map((node) => node.dataset.nodeId)), ['nd_terms']);
    assert.equal(await docTop(), before, 'the document does not move under the click');
    // This document's text nodes are not laid out apart, so the title's words are clicked where they are, not by position.
    await page.locator('.gxd-copy-view [data-node-id="nd_title"] .fmdoc-run').first().dispatchEvent('click');
    assert.equal(await focused(), 'nd_title');
    assert.deepEqual(await page.locator('.gxd-copy-view .gxd-copy-mark').evaluateAll((nodes) => nodes.map((node) => node.dataset.nodeId)), ['nd_title']);
    // Typed in, the document is drawn again and the words stay marked.
    await page.keyboard.type('!');
    await page.waitForFunction(() => document.querySelector('.gxd-copy-view [data-node-id="nd_title"].gxd-copy-mark')?.textContent.includes('proposal!'));
    await page.keyboard.press('Backspace');
    await page.locator('[data-copy="nd_intro"]').focus();
    await page.locator('[data-copy="nd_intro"]').blur();
    // Leaving keeps the document where it is; the next step lays it over the page in exactly that place.
    const carried = await page.evaluate(() => {
      const r = document.querySelector('.gxd-copy-view .gxd-doc').getBoundingClientRect();
      window.handle.destroy();
      window.studioOn = false;
      window.handle = window.mountCopy();
      const ghost = document.querySelector('.gxd-ghost-doc')?.getBoundingClientRect();
      return { from: [r.left, r.top, r.width].map(Math.round), ghost: ghost && [ghost.left, ghost.top, ghost.width].map(Math.round) };
    });
    assert.deepEqual(carried.ghost, carried.from, 'the carried document starts where it was');
    await page.waitForSelector('[data-copy="nd_terms"]');
    assert.equal(await page.locator('.gxs-title-actions [data-advanced]').count(), 0, 'no Advanced without the template editor');
    await page.evaluate(() => window.handle.destroy());
    assert.equal(await page.locator('.gxs-title-actions [data-advanced]').count(), 0, 'Advanced leaves with the step');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-97: the parts of the wording down the left. Each is listed by its heading; one can be gone to, deleted (the title
// and a heading over something other than text cannot) and the deletion undone, and parts added after any one or at the
// end. The document beside it changes at once, and the setup's `copy_sections` carries what was removed and added.
test('the wording step lists its parts, which can be added and deleted', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div class="gxs"><div class="gxs-step" style="height:760px;display:flex;flex-direction:column;padding:24px"><div class="gxs-title-actions"></div><div class="gxs-body" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column"></div></div></div>');
    for (const name of ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js']) await page.addScriptTag({ content: await lib(name) });
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    await page.evaluate(() => {
      const definition = FMDocModel.createDocument({ kind: 'document' });
      const text = (id, words, style) => ({ ...FMDocModel.createNode('text'), id, props: { blocks: [{ id: `${id}_b`, type: 'paragraph', align: 'left', ...(style ? { style_ref: style } : {}), runs: [{ text: words }] }] } });
      const words = { t: 'Contingency agreement', o: 'You are filing a claim with your insurance company for damage to the property.', h1: 'What we do', p1: 'We inspect and document the damage and meet your adjuster at the property.', h2: 'Claim denied', p2: 'If your insurance company denies your claim, this agreement ends and you owe us nothing.', h3: 'Payment terms' };
      definition.pages[0].children = Object.entries(words).map(([id, value]) => text(id, value, /^h|^t$/.test(id) ? 'h3' : undefined));
      const fields = Object.entries(words).map(([id, value]) => ({ node_id: id, role: id === 't' ? 'title' : /^h/.test(id) ? 'heading' : 'text', text: value }));
      const sections = [
        { id: 't', heading: 't', texts: ['o'], nodes: ['t', 'o'], title: true, removable: false },
        { id: 'h1', heading: 'h1', texts: ['p1'], nodes: ['h1', 'p1'], removable: true },
        { id: 'h2', heading: 'h2', texts: ['p2'], nodes: ['h2', 'p2'], removable: true },
        { id: 'h3', heading: 'h3', texts: [], nodes: ['h3'], removable: false }
      ];
      window.changes = [];
      window.mountCopy = (selections = {}) => window.__mount(document.querySelector('.gxs-body'), {
        options: { part: 'copy' }, selections: { document_kind: 'proposal', theme_id: 'thm_clean', ...selections }, step: { title: 'Check your wording' },
        actions: document.querySelector('.gxs-title-actions'),
        L: (key, text) => text, esc: (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
        change: (patch) => window.changes.push(patch),
        read: async () => structuredClone({ fields, sections, preview: { theme_id: 'thm_clean', resolved_definition: definition, widget_data: {}, theme: null, theme_vars: {} } })
      });
      window.handle = window.mountCopy();
    });
    await page.waitForSelector('.gxd-copy-nav-item');
    const listed = () => page.locator('.gxd-copy-nav-item').evaluateAll((items) => items.map((item) => item.querySelector('.gxd-copy-nav-go').textContent + (item.querySelector('[data-sec-delete]') ? ' ×' : '')));
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.gxd-copy-view [data-node-id]')].map((node) => node.dataset.nodeId).filter((id) => !/^nd_/.test(id) || /^nd_gx/.test(id)));
    assert.deepEqual(await listed(), ['Contingency agreement', 'What we do ×', 'Claim denied ×', 'Payment terms'], 'each part by its heading; the title and a heading alone cannot be deleted');
    const nav = await page.locator('.gxd-copy-nav').boundingBox(), fields = await page.locator('.gxd-copy-fields').boundingBox();
    assert.ok(nav.x + nav.width <= fields.x && nav.width < 200, `a thin list left of the fields (${Math.round(nav.width)}px)`);
    // Going to a part focuses its first field.
    await page.locator('.gxd-copy-nav-item[data-sec=h2] [data-sec-go]').click();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.copy), 'h2');
    assert.equal(await page.locator('.gxd-copy-nav-item.gxd-on').getAttribute('data-sec'), 'h2');
    // Deleting a part takes its heading and text out of the fields and the document, and can be undone.
    await page.locator('.gxd-copy-nav-item[data-sec=h1] [data-sec-delete]').click({ force: true });
    assert.deepEqual(await listed(), ['Contingency agreement', 'Claim denied ×', 'Payment terms']);
    assert.equal(await page.locator('[data-copy=p1]').count(), 0);
    await page.waitForFunction(() => !document.querySelector('.gxd-copy-view [data-node-id="h1"]'));
    assert.deepEqual((await page.evaluate(() => window.changes)).at(-1).copy_sections, { removed: ['h1'], added: [] });
    await page.locator('[data-sec-undo]').click();
    assert.deepEqual(await listed(), ['Contingency agreement', 'What we do ×', 'Claim denied ×', 'Payment terms'], 'undone');
    await page.locator('.gxd-copy-nav-item[data-sec=h1] [data-sec-delete]').click({ force: true });
    // A part added after another: its heading is selected to type over; its text goes in under it, in the document too.
    await page.locator('.gxd-copy-nav-item[data-sec=h2] [data-sec-add-after]').click({ force: true });
    await page.keyboard.type('Warranty');
    await page.locator('.gxd-copy-new textarea').fill('Our workmanship is warranted for ten years from the day the work is finished.');
    assert.deepEqual(await listed(), ['Contingency agreement', 'Claim denied ×', 'Warranty ×', 'Payment terms']);
    await page.waitForFunction(() => document.querySelector('.gxd-copy-view')?.textContent.includes('warranted for ten years'));
    const ids = await shown(), added = ids.filter((id) => /^nd_gx/.test(id));
    assert.equal(added.length, 2, 'a heading and its text');
    assert.ok(ids.indexOf(added[0]) === ids.indexOf('p2') + 1 && ids.indexOf(added[1]) < ids.indexOf('h3'), `after the part it was added after (${ids})`);
    // Add section, at the end.
    await page.locator('[data-sec-add]').click();
    assert.equal((await listed()).at(-1), 'New section ×');
    const last = (await page.evaluate(() => window.changes)).at(-1);
    const [warranty, end] = last.copy_sections.added;
    assert.deepEqual(last.copy_sections, { removed: ['h1'], added: [{ id: warranty.id, after: 'h2' }, { id: end.id, after: 'h3' }] });
    assert.equal(last.copy[`${warranty.id}_h`], 'Warranty');
    assert.equal(await page.evaluate(() => window.handle.summary()), '3 changes', 'one removed and two added');
    // Deleting a part added drops it and its words.
    await page.locator(`.gxd-copy-nav-item[data-sec="${end.id}"] [data-sec-delete]`).click({ force: true });
    assert.deepEqual(Object.keys((await page.evaluate(() => window.changes)).at(-1).copy).sort(), [`${warranty.id}_h`, `${warranty.id}_t`]);
    // The parts are the setup's selections: back on the step, they are as they were left.
    await page.evaluate(() => { const last = window.changes.at(-1); window.handle.destroy(); window.handle = window.mountCopy(last); });
    await page.waitForSelector('.gxd-copy-nav-item');
    assert.deepEqual(await listed(), ['Contingency agreement', 'Claim denied ×', 'Warranty ×', 'Payment terms']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-29: on a phone the fields sit over the document and scroll on their own (they used to run on under the document,
// out of reach), and a pill says how many are left below the edge; tapping it scrolls to the next. The heading's (i)
// tip is drawn above the style cards and their arrows.
test('on a phone the wording scrolls above the document and says how much is left', async () => {
  // The sheet's CSS is the setup style's (flows phase 2), moved from guided-setup.js.
  const guided = await lib('flows/styles/setup-sheet.js');
  const tipLayer = Number(/\.gxs-info-tip\{[^}]*z-index:(\d+)/.exec(guided)?.[1]);
  const cardLayers = Math.max(10, ...[...(await lib('guided-experiences/documents-setup.js')).matchAll(/\.gxd-(?:arrow|card|expand)[^{]*\{[^}]*z-index:(\d+)/g)].map((m) => Number(m[1])));
  assert.ok(tipLayer > cardLayers, `the (i) tip (${tipLayer}) is above the style cards and arrows (${cardLayers})`);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, hasTouch: true }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div class="gxs"><div class="gxs-step" style="height:620px;display:flex;flex-direction:column;padding:6px 16px 20px;box-sizing:border-box"><div class="gxs-title-actions"></div><div class="gxs-body" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column"></div></div></div>');
    for (const name of ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js']) await page.addScriptTag({ content: await lib(name) });
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    await page.evaluate(() => {
      const definition = FMDocModel.createDocument({ kind: 'document' });
      const text = (id, words) => ({ ...FMDocModel.createNode('text'), id, props: { blocks: [{ id: `${id}_b`, type: 'paragraph', align: 'left', runs: [{ text: words }] }] } });
      const words = 'Signing accepts the option marked as selected, any add-ons listed with it, and the total shown.';
      const fields = [{ node_id: 'nd_title', role: 'title', text: 'Roof Estimate' }, { node_id: 'nd_intro', role: 'text', text: words }];
      for (const name of ['Option', 'Approval', 'Payment terms', 'Warranty', 'Next steps']) fields.push({ node_id: `nd_${fields.length}`, role: 'heading', text: name }, { node_id: `nd_${fields.length + 1}`, role: 'text', text: words });
      definition.pages[0].children = fields.map((field) => text(field.node_id, field.text));
      window.FirstMateEmbeddableApps = { mount: async () => ({}), getApp: () => null, evaluateAccess: () => ({ allowed: false }) };
      window.handle = window.__mount(document.querySelector('.gxs-body'), {
        options: { part: 'copy' }, selections: { document_kind: 'proposal', theme_id: 'thm_clean' }, step: { title: 'Check your wording' },
        actions: document.querySelector('.gxs-title-actions'), L: (key, text) => text, esc: (value) => String(value), change: () => {},
        read: async () => ({ fields, preview: { theme_id: 'thm_clean', resolved_definition: definition, widget_data: {}, theme: null, theme_vars: {} } })
      });
    });
    await page.waitForSelector('[data-copy="nd_title"]');
    await page.waitForTimeout(600);
    const geometry = () => page.evaluate(() => {
      const edit = document.querySelector('.gxd-copy-edit'), view = document.querySelector('.gxd-copy-view'), more = document.querySelector('[data-copy-more]');
      return { editBottom: edit.getBoundingClientRect().bottom, viewTop: view.getBoundingClientRect().top, viewHeight: view.getBoundingClientRect().height, scrollable: edit.scrollHeight > edit.clientHeight + 2, scrollTop: edit.scrollTop, more: more.hidden ? '' : more.textContent.trim() };
    });
    const start = await geometry();
    assert.ok(start.editBottom <= start.viewTop + 1, `the fields end above the document (${start.editBottom} vs ${start.viewTop})`);
    assert.ok(start.viewHeight >= 250, `the document keeps its room (${start.viewHeight}px)`);
    assert.ok(start.scrollable, 'the fields scroll on their own');
    assert.match(start.more, /^\d+ more below$/, 'the pill says how many fields are left');
    const left = Number(start.more.split(' ')[0]);
    // A finger that lands on the pill and drags scrolls the fields, as it does anywhere else on them.
    const pill = await page.locator('[data-copy-more]').boundingBox(), cdp = await page.context().newCDPSession(page);
    const x = pill.x + pill.width / 2, y = pill.y + pill.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 5 }] }); await page.waitForTimeout(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
    assert.ok(Math.abs((await geometry()).scrollTop - 40) <= 6, `a drag on the pill moves the fields with the finger (${(await geometry()).scrollTop})`);
    await page.evaluate(() => { document.querySelector('.gxd-copy-edit').scrollTop = 0; });
    await page.waitForTimeout(200);
    await page.locator('[data-copy-more]').tap();
    await page.waitForTimeout(700);
    const moved = await geometry();
    assert.ok(moved.scrollTop > 0, 'tapping the pill scrolls to the next field');
    assert.ok(!moved.more || Number(moved.more.split(' ')[0]) < left, `fewer are left after it (${moved.more})`);
    await page.evaluate(() => { const edit = document.querySelector('.gxd-copy-edit'); edit.scrollTop = edit.scrollHeight; });
    await page.waitForTimeout(200);
    assert.equal((await geometry()).more, '', 'at the end the pill goes');
    assert.equal(await page.locator('.gxd-copy-fields.gxd-more').count(), 0, 'and so does the fade');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// FM-615: the first question's large proposal says it is the one to start with by its size alone (no badge), and a
// question with two answers has the same gutter between its tiles as either side of them, and sits midway between
// the question and the footer (the sheet's own step padding, 8px above and 24px below, framing it as in guided-setup.js).
test('two-answer questions are spaced evenly and the first question has no recommended badge', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    const css = await choiceCss();
    const show = (part, width) => page.evaluate(({ part, width, css }) => {
      document.body.innerHTML = `<style>${css}</style><div class="gxs"><div class="gxs-step" style="width:${width}px;box-sizing:border-box;padding:8px 28px 24px;display:flex;flex-direction:column"><h2 style="margin:4px 0 12px;font-size:22px">Question</h2><div class="gxs-body"></div></div></div>`;
      window.__mount(document.querySelector('.gxs-body'), { options: { part }, selections: {}, step: { title: 'Question' }, L: (key, text) => text, esc: (value) => String(value), change: () => {} });
    }, { part, width, css });
    await show('kind', 900);
    assert.equal(await page.locator('.gxd-feature').count(), 1, 'the proposal is still the large choice');
    assert.equal(await page.locator('.gxd-badge').count(), 0, 'no "Recommended to start" badge');
    for (const [part, width] of [['presentation', 900], ['detail', 1200], ['scope', 700]]) {
      await show(part, width);
      const m = await page.evaluate(() => {
        const box = (node) => node.getBoundingClientRect(), step = box(document.querySelector('.gxs-step')), title = box(document.querySelector('h2'));
        const [a, b] = [...document.querySelectorAll('.gxs-choices .gxd-tile')].map(box);
        return { left: a.left - step.left - 28, middle: b.left - a.right, right: step.right - 28 - b.right, above: a.top - title.bottom, below: step.bottom - Math.max(a.bottom, b.bottom) };
      });
      assert.ok(Math.abs(m.left - m.middle) <= 1 && Math.abs(m.right - m.middle) <= 1, `${part} at ${width}px: even gutters ${JSON.stringify(m)}`);
      assert.ok(Math.abs(m.above - m.below) <= 4, `${part} at ${width}px: as much room above as below ${JSON.stringify(m)}`);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-46: on a phone the two answers are full-width rectangles, one above the other, sharing the sheet's height evenly
// (two side-by-side squares wasted the tray): each fills the step's width, they are equally tall, and together they
// take the room the sheet gives the step.
test('on a phone two answers stack as equal full-width rectangles that fill the step', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addScriptTag({ type: 'module', content: (await lib('guided-experiences/documents-setup.js')) + '\nwindow.__mount = mount;' });
    await page.waitForFunction(() => typeof window.__mount === 'function');
    const css = await choiceCss();
    for (const part of ['presentation', 'detail', 'scope']) {
      const m = await page.evaluate(({ part, css }) => {
        // The sheet's step on a phone: a fixed height (two-thirds of the screen less the head and foot), 16px sides.
        document.body.innerHTML = `<style>body{margin:0}.gxs-body{flex:0 0 auto}${css}</style><div class="gxs"><div class="gxs-step" style="height:460px;box-sizing:border-box;padding:6px 16px 20px;display:flex;flex-direction:column"><div class="gxs-body"></div></div></div>`;
        window.__mount(document.querySelector('.gxs-body'), { options: { part }, selections: {}, step: { title: 'Question' }, L: (key, text) => text, esc: (value) => String(value), change: () => {} });
        const step = document.querySelector('.gxs-step').getBoundingClientRect();
        const tiles = [...document.querySelectorAll('.gxs-choices .gxd-tile')].map((node) => node.getBoundingClientRect());
        return { step: { left: step.left + 16, right: step.right - 16, height: step.height - 26 }, tiles: tiles.map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height })) };
      }, { part, css });
      const [a, b] = m.tiles;
      assert.equal(m.tiles.length, 2, part);
      assert.ok(b.top >= a.bottom, `${part}: the second answer is below the first ${JSON.stringify(m)}`);
      for (const tile of m.tiles) assert.ok(Math.abs(tile.left - m.step.left) <= 1 && Math.abs(tile.right - m.step.right) <= 1, `${part}: each answer is as wide as the step ${JSON.stringify(m)}`);
      assert.ok(Math.abs(a.height - b.height) <= 1, `${part}: equally tall ${JSON.stringify(m)}`);
      assert.ok(a.height < a.right - a.left && a.height >= 190, `${part}: wider than tall, and they take the room (${a.height}px each) ${JSON.stringify(m)}`);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
