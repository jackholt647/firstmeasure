import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Settings › My Settings, Notifications and AI Agents (libraries/apps/settings/personal.js, notifications.js), on the
// settings kit: what each sends when something is changed, for a person who may change it and for one who may not.

const root = fileURLToPath(new URL('../../', import.meta.url));
const types = { '.js':'text/javascript', '.css':'text/css', '.html':'text/html' };

async function open({ size = 'desktop', setup, script, mount }, run){
  const server = http.createServer(async (request, response) => {
    const file = new URL(request.url, 'http://x').pathname;
    try { response.setHeader('Content-Type', types[path.extname(file)] || 'text/html'); response.end(file === '/' ? '<!doctype html><body style="margin:0"><main id="host" style="height:800px"></main>' : await readFile(path.join(root, file))); }
    catch { response.statusCode = 404; response.end(); }
  }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true });
  try {
    const page = await browser.newPage({ viewport:size === 'phone' ? { width:390, height:844 } : { width:1200, height:850 } }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(setup.run, setup.with);
    await page.addScriptTag({ url:'/libraries/settings-kit/kit.js' });
    await page.addScriptTag({ url:script });
    await page.evaluate(mount.run, mount.with);
    await run(page);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing is wider than the page');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
}

const notificationServer = ({ personal = true, organization = false, lock = 'unlocked' } = {}) => {
  window.calls = []; window.records = []; window.may = { personal, organization }; window.lock = lock;
  const did = (name, value) => { window.calls.push({ name, value }); };
  window.PlatformAPI = { notifications:{
    rules:async () => ({ permissions:{ ...window.may }, locks_revision:0, history:[], rules:window.records, tags:[{ id:'proposal', label:'Proposal', archived:false }, { id:'old', label:'Old', archived:true }], scopes:[], document_workflows:[{ id:'roof-doc', label:'Roofing proposal' }],
      events:[{ event:'document.signed', label:'Document signed', description:'A document was signed.', notification:{ source:'documents', group:'signatures' }, source_label:'Documents', tag_path:'payload.document_tags', group_paths:['project_id', 'payload.document_id'] }] }),
    preferences:async () => ({ permissions:{ ...window.may }, configuration_revision:1, quiet_hours:null, preferences:{ in_app:{ messages:true }, push:{ messages:true }, email:{}, sms:{} },
      catalog:[{ id:'legacy.messages', kind:'app', label:'Messages', definitions:[{ key:'messages', label:'Messages', description:'Incoming messages', lock_mode:window.lock, editable:window.may.organization || window.lock !== 'full', removable:false }] },
        ...(window.records.length ? [{ id:'custom', kind:'app', label:'Signatures', definitions:[{ key:'workflow.custom_1', rule_id:'custom_1', label:window.records[0].intent, description:'', personal:true, lock_mode:'unlocked', editable:true, removable:true }] }] : [])] }),
    savePreferences:async (org, patch) => did('preferences', structuredClone(patch)),
    saveQuietHours:async (org, value) => did('quiet', value),
    addRegistration:async (org, input) => { did('add', input); if (!window.tried){ window.tried = true; throw new Error('Try that again'); } window.records.push({ id:'custom_1', intent:input.title, enabled:true, revision:1 }); },
    deleteRule:async (org, id, revision) => { did('delete', { id, revision }); window.records = []; },
    defaults:async () => ({ revision:3, locks_revision:0, locks:[] }),
    saveDefaults:async (org, revision) => did('defaults', revision), resetDefaults:async (org, revision) => did('reset', revision),
    saveLock:async (org, patch) => { did('lock', patch); window.lock = patch.mode; }
  } };
  window.PlatformRealtime = { subscribe:(org, topic, handler) => { window.topic = topic; window.elsewhere = handler; return () => {}; } };
};
const showNotifications = async () => { const app = window.FirstMateNotificationSettings, read = await app.read('org', 'default'); app.app.mount(document.querySelector('#host'), { orgId:'org', ...read, section:'list' }); };
const sent = async (page, name) => { await page.waitForFunction((name) => window.calls.some((one) => one.name === name), name); return page.evaluate((name) => window.calls.findLast((one) => one.name === name).value, name); };
const notifications = (options, run) => open({ size:options.size, setup:{ run:notificationServer, with:options }, script:'/libraries/apps/settings/notifications.js', mount:{ run:showNotifications } }, run);
const go = async (page, id) => { const link = page.locator(`.fmst-nav [data-go="${id}"]`); if (!await link.isVisible()) await page.locator('.fmst-back').click(); await link.click(); };
const messages = (page) => page.locator('[data-key="messages"]');

for (const size of ['desktop', 'phone']) test(`notifications: each way of being told saves by itself (${size})`, () => notifications({ size }, async (page) => {
  await messages(page).locator('[data-mode=silent]').click();
  // Each click goes out at once, so one choice may take two saves.
  await page.waitForFunction(() => window.calls.some((one) => one.value.in_app_sound?.messages === false) && window.calls.some((one) => one.value.in_app?.messages === true));
  await messages(page).locator('[data-more]').click();
  await messages(page).locator('button[data-way=email]').click();
  await page.waitForFunction(() => window.calls.some((one) => one.value.email?.messages === true));
  // The assistant, or another device, changes it: the row is drawn again and stays open.
  assert.equal(await page.evaluate(() => window.topic), 'notifications.settings');
  await page.evaluate(() => { document.activeElement?.blur(); window.records.push({ id:'custom_1', intent:'Signed proposals', enabled:true, revision:1 }); window.elsewhere(); });
  await page.locator('[data-key="workflow.custom_1"]').waitFor();
  assert.equal(await messages(page).evaluate((row) => row.classList.contains('open')), true);
}));

test('notifications: add one, keep what was typed when it fails, remove it', () => notifications({}, async (page) => {
  await page.locator('[data-act=add]').first().click();
  assert.equal(await page.locator('[data-tag]').count(), 1, 'a tag nobody uses any more is not offered');
  await page.locator('input[data-title]').fill('Signed proposals');
  await page.locator('[data-tag=proposal]').click();
  await page.locator('[data-method=sms]').click();
  await page.locator('[data-choose=flow]').click(); await page.getByText('Roofing proposal', { exact:true }).click();
  await page.locator('[data-choose=path]').click(); await page.getByText('Document', { exact:true }).last().click();
  await page.locator('[data-act=create]').click();
  await page.locator('.fmst-said.on', { hasText:'Try that again' }).waitFor();
  assert.equal(await page.locator('input[data-title]').inputValue(), 'Signed proposals');
  await page.locator('[data-act=create]').click();
  await page.locator('[data-key="workflow.custom_1"]').waitFor();
  const input = await sent(page, 'add');
  assert.deepEqual({ tags:input.tags, methods:input.methods, flow:input.document_workflow_id, group:input.group }, { tags:['proposal'], methods:['in_app', 'sms'], flow:'roof-doc', group:{ path:'payload.document_id', alert:'every', window_seconds:300 } });
  await page.locator('[data-key="workflow.custom_1"] [data-more]').click();
  await page.locator('[data-key="workflow.custom_1"] [data-remove]').click();
  await page.locator('.fmst-btn.sure').click();
  assert.deepEqual(await sent(page, 'delete'), { id:'custom_1', revision:1 });
  await page.locator('[data-key="workflow.custom_1"]').waitFor({ state:'detached' });
}));

test('notifications: quiet hours save by themselves', () => notifications({}, async (page) => {
  await go(page, 'quiet');
  await page.locator('[data-path=enabled]').check({ force:true });
  const quiet = await sent(page, 'quiet');
  assert.equal(quiet.enabled, true); assert.equal(quiet.start, '22:00'); assert.deepEqual(quiet.methods.sort(), ['audio', 'push', 'sms']);
}));

test('notifications: who runs the company locks one and sets what new people start with', () => notifications({ organization:true }, async (page) => {
  await messages(page).locator('[data-more]').click();
  await messages(page).locator('[data-lock=full]').click();
  assert.deepEqual(await sent(page, 'lock'), { revision:0, key:'messages', mode:'full' });
  await messages(page).locator('[data-lock=full][aria-checked=true]').waitFor();
  await go(page, 'company');
  await page.locator('[data-act=mine]').click(); await page.locator('.fmst-btn.sure').click();
  assert.equal(await sent(page, 'defaults'), 3);
  await page.locator('[data-act=reset]').click(); await page.locator('.fmst-btn.sure').click();
  assert.equal(await sent(page, 'reset'), 3);
}));

test('notifications: what the company locked cannot be changed, and nothing of the company is offered', () => notifications({ lock:'full' }, async (page) => {
  assert.equal(await messages(page).locator('[data-mode=off]').isDisabled(), true);
  assert.equal(await messages(page).locator('input[data-way=push]').isDisabled(), true);
  assert.equal(await page.locator('[data-lock], .fmst-nav [data-go=company]').count(), 0);
}));

const person = () => {
  window.kept = { interface_locale:'en-US', language:'fr', auto_translate_messages:true, sidebar_width:310, left_column_behavior:'locked', left_column_channels:true };
  window.Portal = { currentUser:{ identity:{ preferences:window.kept } }, sidebarWidth:{ normalize:(value) => Number(value) || 250, min:220, max:420, apply:(value) => { window.applied = value; } } };
  window.PlatformLanguage = { enabled:() => true, text:(space, key, english) => english, context:() => ({ locale:'en-US' }), refresh:async () => {}, supportedLanguages:[{ code:'en-US', label:'English (US)' }, { code:'fr-FR', label:'Français' }], translationLanguages:[{ code:'fr', label:'French' }] };
  window.PlatformAPI = { preferences:{ get:async () => ({ preferences:window.kept }), patch:async (value) => { window.patch = value; return { preferences:{ ...window.kept, ...value } }; } } };
};
test('My Settings shows what the person has, and saves only that', async () => {
  for (const [language, translate, column] of [[true, false, false], [false, true, false], [false, false, true], [true, true, true]]) {
    await open({ setup:{ run:person }, script:'/libraries/apps/settings/personal.js',
      mount:{ run:(may) => { window.FirstMatePersonalSettings.my.mount(document.querySelector('#host'), { orgId:'org', may, section:'my_settings' }); }, with:{ language, translate, column } } }, async (page) => {
      await page.locator('[data-doc=preferences]').waitFor();
      assert.equal(await page.locator('[data-path-of=interface_locale]').count(), Number(language));
      assert.equal(await page.locator('[data-path-of=language]').count(), Number(translate));
      assert.equal(await page.locator('[data-path=sidebar_width]').count(), Number(column));
      if (column) { await page.locator('[data-path=sidebar_width]').fill('280'); assert.equal(await page.evaluate(() => Number(window.applied)), 280); }
      else if (translate) await page.locator('[data-path=auto_translate_messages]').uncheck({ force:true });
      else { await page.locator('[data-path-of=interface_locale] button').click(); await page.getByText('Français', { exact:true }).click(); }
      await page.waitForFunction(() => window.patch);
      const patch = await page.evaluate(() => window.patch);
      assert.equal(Object.hasOwn(patch, 'interface_locale'), language);
      assert.equal(Object.hasOwn(patch, 'language'), translate);
      assert.equal(Object.hasOwn(patch, 'sidebar_width'), column);
      await page.locator('.fmst-said.on').getByText('Saved', { exact:true }).waitFor();
    });
  }
});

test('AI Agents: the company’s assistant saves by itself; someone without that right sees only their own page', async () => {
  const setup = { run:() => {
    window.saved = [];
    window.AssistantAPI = { settings:{ load:async () => ({ settings:{ assistant_name:'Mate' } }), save:async (org, value) => { window.saved.push(value); } }, profile:{ load:async () => ({ profile:{} }), save:async (org, value) => { window.saved.push(value); } }, memories:{ list:async () => ({ memories:[{ id:'m1', content:'Whole dollars' }] }), add:async (org, value) => { window.saved.push(value); }, remove:async (org, id) => { window.saved.push(id); }, update:async () => {}, clear:async () => {} }, catalog:async () => ({ agents:[] }) };
  } };
  await open({ setup, script:'/libraries/apps/settings/personal.js', mount:{ run:() => { window.FirstMatePersonalSettings.ai.mount(document.querySelector('#host'), { orgId:'org', company:true, section:'company' }); } } }, async (page) => {
    const messages = page.locator('[data-path=allow_messaging]');
    await messages.waitFor({ state:'attached' });
    assert.equal(await messages.isChecked(), false, 'it does not message customers until somebody says so');
    await messages.check({ force:true });
    await page.waitForFunction(() => window.saved.some((one) => one.allow_messaging === true && one.assistant_name === 'Mate'));
  });
  await open({ setup, script:'/libraries/apps/settings/personal.js', mount:{ run:() => { window.FirstMatePersonalSettings.ai.mount(document.querySelector('#host'), { orgId:'org', company:false, section:'you' }); } } }, async (page) => {
    await page.locator('[data-doc="memories:m1"]').waitFor();
    assert.equal(await page.locator('.fmst-nav [data-go=company]').count(), 0);
    await page.locator('[data-new]').fill('Short answers'); await page.locator('[data-act=add]').click();
    await page.waitForFunction(() => window.saved.includes('Short answers'));
  });
});
