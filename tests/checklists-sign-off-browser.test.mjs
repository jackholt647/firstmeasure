// FM-450: on the project Checklists tab, "To sign" on a checklist that needs a signature is a button that opens
// the sign-off (a name and a drawn signature, once every item is done) and saves it through signChecklist.
// GP-502: it is a small yellow tag beside "Default" under the title, never a button in the actions row; on a phone the
// list on screen heads the tab (GP-459), so its tag is in the header.
// Runs the real app.js in Chromium at the reporter's phone width with Portal and CrewAPI stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

const item = (id, completed) => ({ id, title: `Item ${id}`, item_type: 'todo', completed, metadata: {} });
const checklist = (id, items, extra = {}) => ({
  id, title: `List ${id}`, audience: 'crew', kind: 'standard', signature_required: true, crew_signature: null,
  can_complete: true, can_edit: true, items, assigned_user_ids: [], assigned_role_ids: [], assigned_resource_group_ids: [],
  customer_access: {}, ...extra
});

async function mount(page, lists) {
  await page.setContent('<!doctype html><html><body><div id="host"><div data-fmcl-app></div></div></body></html>');
  await page.evaluate((lists) => {
    window.__signed = [];
    window.__toasts = [];
    // The portal's current user carries no name of its own; the page's __APP does (as on dev).
    window.__APP = { userId: 'user_1', userName: 'Sam Signer' };
    window.Portal = { currentUser: { id: 'user_1', user_id: 'user_1' }, util: { injectCSS: (id, css) => document.head.insertAdjacentHTML('beforeend', `<style id="${id}">${css}</style>`) }, ui: { showToast: (title, message, ok) => window.__toasts.push({ title, message, ok }) } };
    window.FirstMateEmbeddableApps = { registerApp: (definition) => { window.__app = definition; } };
    window.CrewAPI = { projects: {
      checklists: async () => ({ checklists: lists, deleted_checklists: [], permissions: {} }),
      signChecklist: async (org, project, checklistId, signature) => {
        window.__signed.push({ org, project, checklistId, signature });
        return { ok: true, checklist: { crew_signature: { signer_name: signature.signer_name, signed_at: new Date().toISOString() } } };
      }
    } };
  }, lists);
  await page.addScriptTag({ content: app });
  await page.evaluate(() => { window.__app.mount({ orgId: 'org_1', projectId: 'project_1', root: document.getElementById('host') }); });
  await page.waitForSelector('[data-fmcl-list]');
}

test('To sign opens the sign-off and saves a drawn signature', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 }, hasTouch: true });
    await mount(page, [checklist('cl_done', [item('a', true), item('b', true)]), checklist('cl_open', [item('c', true), item('d', false)])]);

    const done = page.locator('[data-fmcl-list="cl_done"]');
    const toSign = page.locator('[data-fmcl-head-of="cl_done"] .fmcl-cl-tags > button[data-fmcl-sign-open]');
    assert.equal(await toSign.count(), 1, '"To sign" is a button among the title\'s tags');
    assert.equal(await page.locator('.fmcl-card-actions [data-fmcl-sign-open]').count(), 0, 'not in the actions row');
    await toSign.click();
    const pad = done.locator('canvas[data-fmcl-sign-pad]');
    assert.ok(await pad.isVisible(), 'tapping it opens the signature pad');
    assert.equal(await done.locator('[data-fmcl-sign-name]').inputValue(), 'Sam Signer', 'the name starts as the signed-in person');

    // Signing with nothing drawn asks for a signature and saves nothing.
    await done.locator('[data-fmcl-sign-save]').click();
    assert.equal((await page.evaluate(() => window.__signed)).length, 0);
    assert.match((await page.evaluate(() => window.__toasts.at(-1)?.message)) || '', /Draw your signature/);

    const box = await pad.boundingBox();
    await page.mouse.move(box.x + 20, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 90, { steps: 8 });
    await page.mouse.move(box.x + 220, box.y + 50, { steps: 8 });
    await page.mouse.up();
    await done.locator('[data-fmcl-sign-save]').click();
    await page.waitForFunction(() => window.__signed.length === 1);
    const [call] = await page.evaluate(() => window.__signed);
    assert.equal(call.checklistId, 'cl_done');
    assert.equal(call.signature.type, 'drawn');
    assert.equal(call.signature.signer_name, 'Sam Signer');
    assert.match(call.signature.image_data, /^data:image\/png;base64,/);
    await page.waitForSelector('[data-fmcl-head-of="cl_done"] .fmcl-signature.signed');
    assert.equal(await done.locator('[data-fmcl-sign]').count(), 0, 'the sign-off closes once signed');

    // A list with items still open says how many are left instead of offering the pad.
    await page.locator('[data-fmcl-view="cl_open"]').click();
    const open = page.locator('[data-fmcl-list="cl_open"]');
    await page.locator('[data-fmcl-head-of="cl_open"] button[data-fmcl-sign-open]').click();
    assert.match(await open.locator('[data-fmcl-sign]').innerText(), /1 to go/);
    assert.equal(await open.locator('canvas[data-fmcl-sign-pad]').count(), 0);
    await open.locator('[data-fmcl-sign-cancel]').click();
    assert.equal(await open.locator('[data-fmcl-sign]').count(), 0, 'Cancel closes it');
  } finally {
    await browser.close();
  }
});

// GP-502: on a desktop card the sign-off is a pill beside "Default" in the card head, the same height as it, and the
// actions row wraps rather than letting its buttons run into each other on a narrow card.
test('To sign sits beside Default on a desktop card', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 870 } });
    // A two-column grid as narrow as the reporter's (each card about 300px wide).
    await mount(page, [checklist('cl_a', [item('a', false)], { source_key: 'setup:safety', title: 'Safety checklist' })]);
    await page.evaluate(() => { document.getElementById('host').style.width = '640px'; });
    const card = page.locator('[data-fmcl-list="cl_a"]');
    const tag = card.locator('.fmcl-cl-head .fmcl-cl-tags [data-fmcl-default]');
    const sign = card.locator('.fmcl-cl-head .fmcl-cl-tags button[data-fmcl-sign-open]');
    assert.equal(await sign.count(), 1);
    const [t, s] = [await tag.boundingBox(), await sign.boundingBox()];
    assert.ok(Math.abs(t.y - s.y) < 2 && Math.abs(t.height - s.height) < 2, `same row, same height (${JSON.stringify({ t, s })})`);
    assert.ok(s.x >= t.x + t.width, 'after Default');
    const boxes = await card.locator('.fmcl-card-actions > *').evaluateAll((nodes) => nodes.filter((n) => n.offsetParent).map((n) => n.getBoundingClientRect().toJSON()));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      assert.ok(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5, `actions ${i} and ${j} do not overlap`);
    }
    await sign.click();
    assert.ok(await card.locator('[data-fmcl-sign]').isVisible(), 'it still opens the sign-off');
  } finally {
    await browser.close();
  }
});
