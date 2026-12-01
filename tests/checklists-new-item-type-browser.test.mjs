// GP-457: the Task/Rating toggle in a checklist's add row starts on what the list mostly holds, keeps the person's
// pick across redraws (adding an item reloads the list), and a tap leaves the item box focused (the phone keyboard
// stays up). Runs the real app.js in Chromium at a phone size with touch, Portal and CrewAPI stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

const item = (id, item_type) => ({ id, title: `Item ${id}`, item_type, completed: false, metadata: {} });
const checklist = (id, items) => ({
  id, title: `List ${id}`, audience: 'crew', kind: 'standard', can_complete: true, can_edit: true, items,
  assigned_user_ids: [], assigned_role_ids: [], assigned_resource_group_ids: [], customer_access: {}
});

async function mount(page, lists) {
  await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><div id="host"><div data-fmcl-app></div></div></body></html>');
  await page.evaluate((lists) => {
    window.__added = [];
    window.__APP = { userId: 'user_1', userName: 'Sam' };
    window.Portal = { currentUser: { id: 'user_1' }, ui: { showToast: () => {} } };
    window.FirstMateEmbeddableApps = { registerApp: (definition) => { window.__app = definition; } };
    window.CrewAPI = { projects: {
      checklists: async () => ({ checklists: lists, deleted_checklists: [], permissions: {} }),
      addItemToChecklist: async (org, project, checklistId, body) => {
        window.__added.push({ checklistId, ...body });
        lists.find((list) => list.id === checklistId).items.push({ id: `new_${window.__added.length}`, title: body.title, item_type: body.item_type, completed: false, metadata: {} });
        return { ok: true };
      }
    } };
  }, lists);
  await page.addScriptTag({ content: app });
  await page.evaluate(() => { window.__app.mount({ orgId: 'org_1', projectId: 'project_1', root: document.getElementById('host') }); });
  await page.waitForSelector('[data-fmcl-list]');
}

const chosen = (page, list) => page.locator(`[data-fmcl-list="${list}"] [data-fmcl-new-item-type].on`).getAttribute('data-fmcl-new-item-type');

test('the add row starts on what the list mostly holds and keeps a pick across a reload', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 }, hasTouch: true, isMobile: true });
    await mount(page, [
      checklist('tasks', [item('a', 'todo'), item('b', 'todo')]),
      checklist('rated', [item('r1', 'rating'), item('r2', 'rating'), item('t', 'todo')]),
      checklist('empty', [])
    ]);
    for (const view of ['tasks', 'rated', 'empty']) {
      const tab = page.locator(`[data-fmcl-view="${view}"]`);
      if (await tab.count()) await tab.first().tap();
      await page.locator(`[data-fmcl-list="${view}"] [data-fmcl-new-item-type]`).first().waitFor();
      assert.equal(await chosen(page, view), view === 'rated' ? 'rating' : 'todo', view);
    }
    const tab = page.locator('[data-fmcl-view="rated"]');
    if (await tab.count()) await tab.first().tap();
    const box = page.locator('[data-fmcl-list="rated"] [data-fmcl-new-item]');
    await box.fill('Gutters');
    await box.focus();
    await page.locator('[data-fmcl-list="rated"] [data-fmcl-new-item-type="todo"]').tap();
    assert.equal(await chosen(page, 'rated'), 'todo');
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-fmcl-new-item')), true, 'the item box keeps focus');
    await page.locator('[data-fmcl-list="rated"] [data-fmcl-add-item]').tap();
    await page.waitForFunction(() => document.querySelectorAll('[data-fmcl-list="rated"] [data-fmcl-item]').length === 4);
    assert.deepEqual(await page.evaluate(() => window.__added), [{ checklistId: 'rated', title: 'Gutters', item_type: 'todo' }]);
    assert.equal(await chosen(page, 'rated'), 'todo', 'the pick survives the reload');
  } finally { await browser.close(); }
});
