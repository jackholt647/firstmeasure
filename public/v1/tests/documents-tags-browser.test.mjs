import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

for (const inline of [false, true]) test(`Template Studio Settings › Tags opens with ${inline ? 'inline' : 'external'} bundles and supports rename, archive, retry and a template's own tag field`, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    const modules = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://studio.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if(path.endsWith('/tag-manager.js')) modules.push(route.request().url());
      if (path.startsWith('/libraries/')) return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'application/javascript', body: await readFile(new URL(`../..${path}`, import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: '<main id="studio"></main>' });
    });
    await page.goto('http://studio.test/');
    await page.evaluate(() => {
      window.toasts = []; window.requests = []; window.failTags = false;
      window.FirstMateEmbeddableApps = { registerApp: app => window.studioApp = app };
      window.Portal = { ui: { showToast: (...args) => window.toasts.push(args) } };
      window.DocumentsAPI = {
        catalog: { get: async () => ({}) }, templates: { list: async () => ({ templates: [] }) },
        themes: { list: async () => ({ themes: [] }) }, workflows: { list: async () => ({ workflows: [] }) },
        folders: { list: async () => ({ folders: [{id:'docfld_marketing',key:'marketing',label:'Marketing',system:true}] }) }
      };
      let tags = [{ id: 'tag_a', label: 'Quote', revision: 1, archived: false }];
      window.PlatformAPI = {
        orgs:{portalState:async()=>({})},branches:{get:async()=>({data:{}})},branchModules:{get:async()=>({data:{}})},
        brandingMedia:{list:async()=>({media:[]})},
        baseUrl: () => '/v1/platform',
        request: async (url, opts) => {
          assertAbsoluteUrl(url);
          window.requests.push({ url, ...opts });
          if(window.failTags) throw new Error('Tags could not load. Try again.');
          if (opts.method === 'PATCH') tags = tags.map(t => ({ ...t, ...opts.body, revision: t.revision + 1 }));
          if (opts.method === 'POST') { const tag = { id:`tag_${tags.length + 1}`, label:opts.body.label, revision:1, archived:false }; tags.push(tag); return { tag:structuredClone(tag), tags:structuredClone(tags) }; }
          return { tags: structuredClone(tags) };
        }
      };
      function assertAbsoluteUrl(url){ if(!url.startsWith('http://studio.test/v1/documents/')) throw new Error('Tag request used an incorrect API URL.'); }
    });
    if(!inline) await page.evaluate(() => { window.DocumentsAPI.request=(path,options)=>window.PlatformAPI.request(`http://studio.test/v1/documents${path}`, options); });
    await page.addScriptTag({url:'http://studio.test/libraries/brand-kit/brand-kit.js'});
    await page.addScriptTag({url:'http://studio.test/libraries/apps/documents/template-editor.js'});
    if(inline) await page.addScriptTag({content:await readFile(new URL('../../libraries/apps/documents/studio.js',import.meta.url),'utf8')});
    else await page.addScriptTag({url:'http://studio.test/libraries/apps/documents/studio.js?v=test'});
    await page.evaluate(() => { window.handle = window.studioApp.mount({ root:document.querySelector('#studio'), orgId:'org' }); });
    // No global Tags button: the organization's tags live in Settings (the gear, top right).
    assert.equal(await page.getByRole('button', { name:'Tags', exact:true }).count(), 0);
    await page.getByRole('button', { name:'Settings', exact:true }).click();
    await page.getByRole('heading', { name:'Tags' }).waitFor();
    assert.equal(await page.locator('[data-studio-settings]').getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', {name:'Rename',exact:true}).click();
    await page.getByLabel('Tag label').fill('Estimate');
    await page.getByRole('button', {name:'Save',exact:true}).click();
    await page.locator('[data-rename]').waitFor();
    assert.match(await page.locator('.fmdx-tags-list').first().innerText(), /Estimate/);
    await page.getByRole('button', {name:'Archive',exact:true}).click();
    await page.getByRole('button', {name:'Restore',exact:true}).waitFor();
    await page.locator('[data-tab="brand-kit"]').click();
    await page.locator('#dsLogoStage').waitFor();
    assert.equal(await page.locator('[data-studio-settings]').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => { window.failTags = true; });
    await page.getByRole('button', {name:'Settings',exact:true}).click();
    await page.getByText('Tags could not load. Try again.', {exact:true}).waitFor();
    await page.evaluate(() => { window.failTags = false; });
    await page.getByRole('button', {name:'Retry',exact:true}).click();
    await page.getByRole('button', {name:'Restore',exact:true}).waitFor();
    // A template's own tag field: pick an existing tag, make a new one, remove one; each change saves at once.
    await page.evaluate(async () => {
      const { mountTagField } = await import('/libraries/apps/documents/tag-manager.js');
      window.savedTags = [];
      const host = document.createElement('div'); host.id = 'field'; document.body.append(host);
      mountTagField(host, 'org', { tags:[], save:async tags => { window.savedTags.push(tags); } });
    });
    await page.getByLabel('Add a tag').click();
    await page.getByLabel('Add a tag').fill('Contingency');
    await page.getByRole('option', { name:'Create “Contingency”' }).click();
    await page.waitForFunction(() => window.savedTags.length === 1);
    assert.deepEqual(await page.evaluate(() => window.savedTags), [['tag_2']]);
    await page.getByRole('button', { name:'Remove Contingency' }).click();
    await page.waitForFunction(() => window.savedTags.length === 2 && window.savedTags[1].length === 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.toasts), []);
    assert.equal(modules[0], `http://studio.test/libraries/apps/documents/tag-manager.js${inline ? '' : '?v=test'}`);
  } finally { await browser.close(); }
});
