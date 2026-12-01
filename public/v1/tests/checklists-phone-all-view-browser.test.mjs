import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-434: "All checklists" is a desktop view. On a phone the strip has no All tab and the first checklist is open;
// widening the window brings the All view back, narrowing it again falls back to the first checklist.
const source = await readFile(new URL('../../libraries/apps/checklists/app.js', import.meta.url), 'utf8');
const latestWrite = await readFile(new URL('../../libraries/platform-latest-write/platform-latest-write.js', import.meta.url), 'utf8');

test('phones get no All checklists view; the first checklist opens instead', async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:433, height:870}});
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<main id="host" style="height:870px"></main>');
    await page.evaluate(() => {
      window.FirstMateEmbeddableApps = {registerApp:(app) => { window.checklistApp = app; }};
      window.Portal = {util:{injectCSS:(_id, css) => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); }}, ui:{showToast:() => {}}, currentUser:{id:'u1', name:'Pat'}};
      const list = (id, title, created_at) => ({id, title, created_at, items:[{id:`${id}-1`, title:'Item', item_type:'todo', completed:false}], signature_required:false, crew_editable:false});
      window.CrewAPI = {projects:{checklists:async () => ({checklists:[list('older', 'Older list', '2026-11-01T00:00:00Z'), list('newer', 'Newer list', '2026-11-02T00:00:00Z')]})}};
    });
    await page.addScriptTag({content:latestWrite});
    await page.addScriptTag({content:source});
    await page.evaluate(() => { window.handle = checklistApp.mount({root:document.querySelector('#host'), orgId:'org', projectId:'p', currentUser:{id:'u1'}}); });
    await page.locator('.fmcl-tabs').waitFor();
    const state = () => page.evaluate(() => ({
      tabs:[...document.querySelectorAll('.fmcl-tabs [data-fmcl-view]')].map((tab) => tab.dataset.fmclView),
      active:document.querySelector('.fmcl-tabs .fmcl-tab.active')?.dataset.fmclView || '',
      lists:[...document.querySelectorAll('[data-fmcl-list]')].map((section) => section.dataset.fmclList)
    }));
    assert.deepEqual(await state(), {tabs:['newer', 'older', 'deleted'], active:'newer', lists:['newer']});

    await page.setViewportSize({width:1200, height:870});
    await page.waitForFunction(() => document.querySelector('[data-fmcl-view="all"]'));
    assert.deepEqual(await state(), {tabs:['all', 'newer', 'older', 'deleted'], active:'all', lists:['newer', 'older']});

    await page.setViewportSize({width:433, height:870});
    await page.waitForFunction(() => !document.querySelector('[data-fmcl-view="all"]'));
    assert.deepEqual(await state(), {tabs:['newer', 'older', 'deleted'], active:'newer', lists:['newer']});

    await page.locator('[data-fmcl-view="older"]').click();
    assert.deepEqual(await state(), {tabs:['newer', 'older', 'deleted'], active:'older', lists:['older']});
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
