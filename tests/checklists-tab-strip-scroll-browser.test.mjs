// GP-454: on a phone the project Checklists tab's list strip scrolls sideways. Picking a list re-renders the app;
// the strip must keep where it was scrolled and bring the picked tab fully into view, moving only the strip.
// Runs the real app.js in Chromium at the reporter's phone width with Portal and CrewAPI stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

const checklist = (id, title) => ({
  id, title, audience: 'crew', kind: 'standard', signature_required: false, crew_signature: null,
  can_complete: true, can_edit: true, items: [{ id: `${id}_a`, title: 'Item', item_type: 'todo', completed: false, metadata: {} }],
  assigned_user_ids: [], assigned_role_ids: [], assigned_resource_group_ids: [], customer_access: {}
});
const lists = ['Safety checklist', 'Pickup for 1051 Middlefork Dr', 'Completion checklist', 'Final walkthrough', 'Materials delivered']
  .map((title, index) => checklist(`cl_${index}`, title));

async function mount(page) {
  await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"><div data-fmcl-app></div></div></body></html>');
  await page.evaluate((lists) => {
    window.Portal = { currentUser: { id: 'user_1', user_id: 'user_1' }, ui: { showToast: () => {} },
      util: { injectCSS: (id, css) => { const style = document.createElement('style'); style.id = id; style.textContent = css; document.head.append(style); } } };
    window.FirstMateEmbeddableApps = { registerApp: (definition) => { window.__app = definition; } };
    window.CrewAPI = { projects: { checklists: async () => ({ checklists: lists, deleted_checklists: [], permissions: {} }) } };
  }, lists);
  await page.addScriptTag({ content: app });
  await page.evaluate(() => { window.__app.mount({ orgId: 'org_1', projectId: 'project_1', root: document.getElementById('host') }); });
  await page.waitForSelector('[data-fmcl-list]');
}

const strip = (page) => page.evaluate(() => {
  const tabs = document.querySelector('.fmcl-tabs');
  const box = tabs.getBoundingClientRect();
  const active = tabs.querySelector('.fmcl-tab.active').getBoundingClientRect();
  return { scrollLeft: tabs.scrollLeft, atEnd: tabs.scrollLeft >= tabs.scrollWidth - tabs.clientWidth - 1, overflow: tabs.scrollWidth > tabs.clientWidth, left: active.left - box.left, right: box.right - active.right, pageX: window.scrollX };
});

test('picking a list keeps the tab strip scrolled and the picked tab in view', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 }, hasTouch: true });
    await mount(page);
    assert.ok((await strip(page)).overflow, 'the five lists overflow the strip');

    // Scroll the strip a little and pick a tab that is fully visible: the strip stays exactly where it was.
    await page.evaluate(() => { document.querySelector('.fmcl-tabs').scrollLeft = 120; });
    const before = (await strip(page)).scrollLeft;
    const visible = await page.evaluate(() => {
      const tabs = document.querySelector('.fmcl-tabs');
      const box = tabs.getBoundingClientRect();
      return [...tabs.querySelectorAll('[data-fmcl-view]')].find((tab) => {
        const rect = tab.getBoundingClientRect();
        return !tab.classList.contains('active') && rect.left >= box.left && rect.right <= box.right - 28;
      })?.dataset.fmclView;
    });
    assert.ok(visible, 'some other tab is fully visible');
    await page.locator(`[data-fmcl-view="${visible}"]`).click();
    await page.waitForSelector(`[data-fmcl-list="${visible}"]`);
    assert.equal((await strip(page)).scrollLeft, before, 'the strip keeps its scroll across the re-render');

    // Pick the last list, half under the fade: the strip scrolls so all of it shows, and the page does not move.
    await page.evaluate(() => { document.querySelector('.fmcl-tabs').scrollLeft = 0; });
    await page.locator('[data-fmcl-view="cl_4"]').click();
    await page.waitForSelector('[data-fmcl-list="cl_4"]');
    const last = await strip(page);
    assert.ok(last.scrollLeft > 0, 'the strip scrolled to the picked tab');
    assert.ok(last.left >= 0 && (last.right >= 28 || last.atEnd), `the picked tab is clear of both edges, or the strip is at its end (${last.left}, ${last.right})`);
    assert.equal(last.pageX, 0);

    // A re-render that does not change the view (a background refresh) leaves the strip where the person put it.
    await page.evaluate(() => { document.querySelector('.fmcl-tabs').scrollLeft = 0; });
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(400);
    assert.equal((await strip(page)).scrollLeft, 0);
  } finally {
    await browser.close();
  }
});
