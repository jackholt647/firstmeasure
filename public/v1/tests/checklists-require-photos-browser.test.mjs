import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-579: "Require photos" asks for a photo on every item of a checklist at once. It is tucked away: an entry in the
// phone's More menu and a switch beside "Require signature" on a desktop. On, every open item without a photo or
// video requirement gets one (one item save each); off, every item's photo or video requirement goes.
const source = await readFile(new URL('../../libraries/apps/checklists/app.js', import.meta.url), 'utf8');
const latestWrite = await readFile(new URL('../../libraries/platform-latest-write/platform-latest-write.js', import.meta.url), 'utf8');
const PHOTO = {id:'required_media', kind:'media', allowed_kinds:['photo'], min_count:1};
const OWN_VIDEO = {id:'own', kind:'media', allowed_kinds:['video'], min_count:1};
const VOICE = {id:'voice', kind:'audio', min_count:1};

async function mount({width, photosRequired, items}){
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true});
  const page = await browser.newPage({viewport:{width, height:900}});
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<main id="host" style="height:900px"></main>');
  await page.evaluate(({photosRequired, items}) => {
    window.pending = [];
    // Writes wait, as on a slow connection, so what shows is the app's own choice and not a reload.
    const later = (name, args) => new Promise((resolve, reject) => pending.push({name, args, resolve, reject}));
    window.FirstMateEmbeddableApps = {registerApp:(app) => { window.checklistApp = app; }};
    window.Portal = {util:{injectCSS:(_id, css) => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); }}, ui:{showToast:() => {}}, currentUser:{id:'u1', name:'Pat'}};
    window.CrewAPI = {projects:{
      checklists:async () => ({checklists:[{id:'cl', title:'Material check', items:items.map((item) => structuredClone(item)), signature_required:false, photos_required:photosRequired, crew_editable:false}]}),
      updateItemInChecklist:(...args) => later('save', args),
      updateChecklist:(...args) => later('update', args)
    }};
  }, {photosRequired, items});
  await page.addScriptTag({content:latestWrite});
  await page.addScriptTag({content:source});
  await page.evaluate(() => { window.handle = checklistApp.mount({root:document.querySelector('#host'), orgId:'org', projectId:'p', currentUser:{id:'u1'}}); });
  await page.locator('[data-fmcl-item="cl::a"]').waitFor();
  const writes = () => page.evaluate(() => pending.map((entry) => entry.name === 'update' ? ['update', entry.args[3]] : ['save', entry.args[3], entry.args[4].metadata.required_attachments]));
  return {browser, page, errors, writes};
}

test('on a phone, More › Require photos asks every open item for a photo and shows it is on', async () => {
  const {browser, page, errors, writes} = await mount({width:430, photosRequired:false, items:[
    {id:'a', title:'Shingles', item_type:'todo', completed:false},
    {id:'b', title:'Video walk', item_type:'todo', completed:false, metadata:{required_attachments:[OWN_VIDEO]}},
    {id:'c', title:'Already loaded', item_type:'todo', completed:true},
    {id:'d', title:'Voice note', item_type:'todo', completed:false, metadata:{required_attachments:[VOICE]}}
  ]});
  try {
    const entry = page.locator('[data-fmcl-more-run="photos-required"]');
    await page.locator('[data-fmcl-more]').click();
    assert.equal(await entry.getAttribute('aria-checked'), 'false');
    assert.equal(await entry.locator('.fmcl-more-state').count(), 0);
    await entry.click();
    assert.deepEqual(await writes(), [
      ['update', {photos_required:true}],
      ['save', 'a', [PHOTO]],
      ['save', 'd', [VOICE, PHOTO]]
    ], 'an item with its own photo or video requirement and an item already done are left alone');
    await page.locator('[data-fmcl-more]').click();
    assert.equal(await entry.getAttribute('aria-checked'), 'true');
    assert.equal(await entry.locator('.fmcl-more-state').count(), 1, 'the entry shows a check');
    assert.equal(await page.locator('[data-fmcl-photos-required]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a desktop, the switch beside Require signature turns it off and takes the photo requirement off every item', async () => {
  const {browser, page, errors, writes} = await mount({width:1280, photosRequired:true, items:[
    {id:'a', title:'Shingles', item_type:'todo', completed:false, metadata:{required_attachments:[PHOTO]}},
    {id:'b', title:'Voice note', item_type:'todo', completed:false, metadata:{required_attachments:[VOICE, PHOTO]}},
    {id:'c', title:'Nails', item_type:'todo', completed:false}
  ]});
  try {
    assert.equal(await page.locator('[data-fmcl-more]').isVisible(), false, 'no More menu on a desktop');
    await page.locator('[data-fmcl-assign]').click();
    const toggle = page.locator('[data-fmcl-photos-required]');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await writes(), [
      ['update', {photos_required:false}],
      ['save', 'a', []],
      ['save', 'b', [VOICE]]
    ]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
