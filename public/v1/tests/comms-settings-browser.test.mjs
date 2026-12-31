import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// GP-745: Communications' settings (public/libraries/apps/comms/settings.js and its pages) against a small server that
// keeps what is saved: every control saves itself, what somebody else saved is kept, a page fits a phone, and what is
// not finished (tracking numbers, number reputation) is nowhere to be found.
// CHROME_PATH=... node --test tests/comms-settings-browser.test.mjs

const LIBRARIES = new URL('../../libraries/', import.meta.url);
const read = (file) => readFile(new URL(file, LIBRARIES), 'utf8');
const files = await Promise.all(['comms-api/comms-api.js', 'editor-frame/editor-frame.js', 'message-editor/message-format.js', 'message-editor/message-editor.js', 'communications-templates/communications-templates.js', 'settings-kit/kit.js', 'settings-kit/apps.js', 'apps/comms/resubscribe.js', 'apps/comms/settings.js', 'apps/comms/settings-phone.js', 'apps/comms/settings-messages.js'].map(read));
const css = await read('settings-kit/kit.css') + await read('settings-kit/apps.css') + await read('apps/comms/settings.css');
const WEEK = [1, 2, 3, 4, 5].map((day) => ({ day, open:'08:00', close:'17:00' }));
let browser;
before(async () => { browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true }); });
after(async () => { await browser?.close(); });

const start = () => ({
  phone:{ ok:true, can_manage:true, can_bill:true, carrier_writes:false, user_id:'alice', default_number:'+12065550199', personal:{ revision:0 }, messaging:{ revision:0 }, people:[{ id:'alice', name:'Alice Hart' }, { id:'bob', name:'Bob Reyes' }], departments:[], groups:[], sms_profiles:[], lines:[{ phone_number:'+12065550199', label:'Main', status:'active', can_manage:true, can_use:true, config:{ revision:0 } }] },
  voice:{ ok:true, settings:{ enabled:true, timezone:'America/Los_Angeles', business_hours:WEEK, holidays:[] }, numbers:[], sms_numbers:[] },
  comms:{ notifications:{ enabled:true, target_role_ids:[], target_user_ids:[] }, email_forwarding:{ enabled:false, fallback_email:'' }, agent:{ enabled:true } },
  project:{ notifications:{ inherit:true }, agent_instructions:'' }, templates:[], lists:[{ key:'new-leads', title:'New leads', list_kind:'call', status:'active', icon:'fa-phone', assigned_user_ids:[], assigned_role_ids:[] }]
});

async function openPage({ width = 1100, height = 860, off = [], options = {}, state = start() } = {}) {
  const context = await browser.newContext({ viewport:{ width, height }, reducedMotion:'reduce' }), page = await context.newPage(), writes = [], errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://settings.test/**', async (route) => {
    const request = route.request(), { pathname } = new URL(request.url()), method = request.method(), body = request.postDataJSON(), json = (value, status = 200) => route.fulfill({ status, contentType:'application/json', body:JSON.stringify(value) });
    if (pathname === '/') return route.fulfill({ contentType:'text/html', body:`<!doctype html><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0;font:14px Arial}#root{height:100vh}${css}</style><div id="root"></div>` });
    if (method !== 'GET') writes.push({ method, path:pathname.replace(/^.*\/organizations\/org\//, ''), body });
    const revise = (now) => { if (Number(body.revision || 0) !== Number(now?.revision || 0)) { void json({ error:'revision_conflict', message:'Someone else saved this first.' }, 409); return null; } return { ...body, revision:Number(now?.revision || 0) + 1 }; };
    if (pathname.endsWith('/phone')) return json(state.phone);
    if (pathname.endsWith('/phone/personal')) { const next = revise(state.phone.personal); if (!next) return; state.phone.personal = next; return json({ ok:true, personal:next }); }
    if (pathname.includes('/phone/groups/')) {
      const id = decodeURIComponent(pathname.split('/').pop()), at = state.phone.groups.findIndex((one) => one.id === id);
      if (method === 'DELETE') { state.phone.groups.splice(at, 1); return json({ ok:true }); }
      const next = revise(state.phone.groups[at]); if (!next) return;
      const group = { ...next, id }; if (at < 0) state.phone.groups.push(group); else state.phone.groups[at] = group;
      return json({ ok:true, group });
    }
    if (pathname.endsWith('/voice/status')) return json(state.voice);
    if (pathname.endsWith('/phone/messaging')) { const next = Number(body.revision || 0) === Number(state.phone.messaging.revision || 0) && { ...body.policy, revision:Number(body.revision || 0) + 1 }; if (!next) return json({ error:'revision_conflict', message:'Someone else saved this first.' }, 409); state.phone.messaging = next; return json({ ok:true, policy:next }); }
    if (pathname.endsWith('/phone/ports')) return json({ ok:true, ports:[], orders:[] });
    if (pathname.endsWith('/projects/p1/settings')) { if (body) state.project = body.overrides; return json({ ok:true, overrides:state.project }); }
    if (pathname.endsWith('/projects/p1/overview')) return json({ ok:true, overview:{}, org_inbox_address:'office@firstmatemail.test' });
    if (pathname.endsWith('/comms/organizations/org/settings')) { if (body) state.comms = body.settings || body; return json({ ok:true, settings:state.comms }); }
    if (pathname.endsWith('/call-lists')) { if (body) { const at = state.lists.findIndex((one) => one.key === body.key), list = { list_kind:'call', ...state.lists[at], ...body }; if (at < 0) state.lists.push(list); else state.lists[at] = list; return json({ ok:true, call_list:list }, 201); } return json({ ok:true, call_lists:state.lists }); }
    if (pathname.endsWith('/sms/consents')) return json({ ok:true, consents:state.stopped || [] });
    if (pathname.endsWith('/sms/resubscribe')) {
      if (method === 'GET') return json({ ok:true, confirmation:{ hash:'b'.repeat(64), methods:['phone', 'written'], statements:[{ id:'permission', text:'They want texts again.' }], numbers:[{ phone_number:new URL(request.url()).searchParams.get('phone_numbers'), source:'inbound_stop', opted_out_at:'2026-12-20T10:00:00Z', carrier_block:false }] } });
      state.stopped = state.stopped.filter((one) => !body.phone_numbers.includes(one.phone_number)); return json({ ok:true, sms_status:{ state:'ok' } });
    }
    if (pathname.endsWith('/config')) return json({ ok:true, configuration:{ follow_ups:{} } });
    return json({ ok:true });
  });
  await page.goto('https://settings.test/');
  await page.evaluate((off) => {
    window.__APP = { userOrgId:'org' };
    window.Portal = { can:(key) => !off.includes(key), util:{ mayUse:() => true } };
    const call = async (url, { method = 'GET', body } = {}) => { const answer = await fetch(url, { method, ...(body === undefined ? {} : { body:JSON.stringify(body), headers:{ 'content-type':'application/json' } }) }), data = await answer.json(); if (!answer.ok) throw Object.assign(new Error(data.message), { code:data.error, status:answer.status }); return data; };
    window.layout = { default:'inbox', members:[['inbox', 'Inbox', 'group'], ['lists', 'Call lists', 'group'], ['manager', 'Calls', 'hidden']].map(([id, title, placement]) => ({ id, title, icon:'fa-inbox', placement })) };
    window.AppChrome = { layout:() => window.layout, saveLayout:async (group, next) => { window.savedLayout = next; } };
    window.PlatformAPI = { request:call, work:{ configuration:async () => ({ configuration:{ revision:1, follow_ups:{ default_time:'', default_title:'Follow-up call', retry_policy:{ enabled:false, steps:[60] }, quick_options:[60], outcomes:[{ id:'reached', label:'Reached', next:'done' }, { id:'no_answer', label:'No answer', next:'retry' }, { id:'later', label:'Later', next:'callback' }] } } }), saveConfiguration:async (org, branch, body) => { window.savedWork = body.follow_ups; return { configuration:{ ...body, revision:2 } }; } }, publication:{ invoke:async () => ({ result:{ email:{ on:true, address:'office@firstmatemail.test' } } }) }, workforce:{ users:async () => ({ users:[{ id:'alice', name:'Alice Hart' }, { id:'bob', name:'Bob Reyes' }] }), accessRoles:async () => ({ roles:[{ id:'office', name:'Office' }] }) } };
  }, off);
  for (const content of files) await page.addScriptTag({ content });
  await page.evaluate((options) => { window.settings = FirstMateCommsSettings.mount(document.querySelector('#root'), { orgId:'org', onView:(...at) => { window.at = at; }, ...options }); }, options);
  const go = async (id) => { await page.locator(`.fmst-nav [data-go="${id}"]`).click(); await page.locator(`.fmst-view[data-page="${id}"] .fmst-card`).first().waitFor(); };
  const wrote = async (count) => { for (let i = 0; i < 80 && writes.length < count; i++) await page.waitForTimeout(50); assert.equal(writes.length, count, JSON.stringify(writes.map((one) => `${one.method} ${one.path}`))); return writes.at(-1); };
  return { page, state, writes, errors, go, wrote, done:async () => { assert.deepEqual(errors, []); await context.close(); } };
}
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.fmst-view')].every((view) => view.scrollWidth <= view.clientWidth));

test('the pages an organization has, and none for what is not finished', async () => {
  const all = await openPage();
  await all.page.locator('.fmst-view[data-page=me]').waitFor();
  assert.deepEqual(await all.page.locator('.fmst-nav [data-go]').evaluateAll((list) => list.map((one) => one.dataset.go)), ['me', 'numbers', 'calls', 'inbox', 'texts', 'chat', 'templates', 'scripts', 'lists', 'layout']);
  for (const id of ['numbers', 'calls', 'inbox', 'texts', 'lists']) { await all.go(id); assert.doesNotMatch(await all.page.locator('.fmst').innerText(), /reputation|tracking|attribution|broadcast/i, id); }
  await all.done();
  const few = await openPage({ off:['comms.voice', 'comms.sms', 'apps.live_chat'] });
  await few.page.locator('.fmst-view .fmst-card').first().waitFor();
  const pages = await few.page.locator('.fmst-nav [data-go]').evaluateAll((list) => list.map((one) => one.dataset.go));
  for (const id of ['me', 'numbers', 'calls', 'chat']) assert.ok(!pages.includes(id), id);
  assert.ok(pages.includes('inbox'));
  await few.done();
});

test('my phone: a switch saves itself, and what somebody else saved meanwhile stays', async () => {
  const { page, state, writes, wrote, done } = await openPage();
  const missed = page.locator('[data-path="notifications.missed_calls"]');
  await missed.waitFor({ state:'attached' });
  assert.equal(await missed.isChecked(), true);
  await missed.locator('xpath=..').click();
  assert.equal((await wrote(1)).body.notifications.missed_calls, false);
  await page.locator('.fmst-said.saved').waitFor();
  // Another tab saves a greeting; the next change here is refused, reads theirs, and goes on top of it.
  state.phone.personal = { ...state.phone.personal, voicemail_greeting:'You reached Alice.', revision:7 };
  await page.locator('[data-path="notifications.texts"]').locator('xpath=..').click();
  await wrote(3);
  assert.deepEqual([writes[2].body.voicemail_greeting, writes[2].body.notifications.texts, writes[2].body.notifications.missed_calls, writes[2].body.revision], ['You reached Alice.', false, false, 7]);
  await done();
});

test('hours: a line that opens into the week, several parts a day, days off, and no save while the times are wrong', async () => {
  const { page, writes, wrote, done } = await openPage({ options:{ section:'me' } });
  await page.locator('[data-own="1"]').click();
  assert.deepEqual((await wrote(1)).body.schedule, { timezone:'America/Los_Angeles', business_hours:WEEK, holidays:[] });
  const time = (day, index, edge) => page.locator(`input[data-day="${day}"][data-index="${index}"][data-edge=${edge}]`), set = (field, value) => field.evaluate((input, value) => { input.value = value; input.dispatchEvent(new Event('change', { bubbles:true })); }, value);
  await set(time(1, 0, 'close'), '12:00'); await wrote(2);
  await page.locator('[data-span-add="1"]').click(); await wrote(3);
  assert.equal(await time(1, 1, 'open').inputValue(), '13:00');
  await set(time(1, 1, 'open'), '11:00');
  await page.locator('.fmst-said.wait').waitFor();
  assert.equal(writes.length, 3, 'hours that overlap are not saved');
  await set(time(1, 1, 'open'), '13:30'); await wrote(4);
  await page.locator('[data-day-on="5"]').locator('xpath=..').click(); await wrote(5);
  await page.locator('[data-day-on="6"]').locator('xpath=..').click(); await wrote(6);
  await set(time(6, 0, 'close'), '00:00'); await wrote(7);
  assert.deepEqual(writes[6].body.schedule.business_hours.filter((one) => [1, 5, 6].includes(one.day)), [{ day:1, open:'08:00', close:'12:00' }, { day:1, open:'13:30', close:'16:00' }, { day:6, open:'08:00', close:'24:00' }]);
  await page.locator('[data-own="0"]').click();
  assert.equal((await wrote(8)).body.schedule, null, 'office hours again');
  await done();
});

test('a team: nothing is saved before it has a name, then it saves itself, is listed, and can be deleted', async () => {
  const { page, state, go, writes, wrote, done } = await openPage();
  await go('numbers');
  await page.locator('[data-go^="numbers|team:"]').click();
  await page.locator('[data-path=label]').waitFor();
  await page.locator('[data-add]').first().click();
  await page.locator('.fmst-menu [data-item]', { hasText:'Bob' }).click();
  await page.locator('.fmst-said.wait').waitFor();
  assert.equal(writes.length, 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-path=label]').fill('Service'); await page.locator('[data-path=label]').press('Tab');
  await wrote(1);
  assert.deepEqual([state.phone.groups[0].label, state.phone.groups[0].user_ids], ['Service', ['bob']]);
  await page.locator('[data-back]').click();
  await page.locator('[data-go^="numbers|team:"]', { hasText:'Service' }).click();
  const off = page.locator('[data-act=team-off]');
  await off.click(); assert.equal(state.phone.groups.length, 1, 'the first press only asks');
  await off.click();
  await page.locator('[data-go="numbers|new:"]').waitFor();
  assert.deepEqual([state.phone.groups, writes.at(-1).method], [[], 'DELETE']);
  assert.equal(await page.locator('[data-go^="numbers|team:"]', { hasText:'Service' }).count(), 0);
  await done();
});

test('inbox: who is told; chosen people wait for a name, and the rest of the settings stay', async () => {
  const { page, state, go, writes, wrote, done } = await openPage();
  await go('inbox');
  await page.getByText('office@firstmatemail.test').waitFor();
  await page.locator('[data-value=some]').click();
  await page.locator('.fmst-said.wait').waitFor();
  assert.equal(writes.length, 0);
  await page.locator('[data-add]').click();
  await page.locator('.fmst-menu [data-item]', { hasText:'Office' }).click();
  await wrote(1);
  await page.locator('.fmst-menu [data-item]', { hasText:'Bob' }).click();
  await wrote(2);
  assert.deepEqual(state.comms.notifications, { enabled:true, target_role_ids:['office'], target_user_ids:['bob'] });
  assert.deepEqual(state.comms.agent, { enabled:true });
  await page.keyboard.press('Escape');
  await page.locator('[data-value=none]').click();
  assert.equal((await wrote(3)) && state.comms.notifications.enabled, false);
  await done();
});

test('texts: an automatic reply is empty and off until somebody writes it, and turning it off empties it', async () => {
  const { page, state, go, done } = await openPage();
  await go('texts');
  const reply = page.locator('[data-path="on.auto_reply_closed"]'), words = page.locator('[data-message=auto_reply_closed]'), field = words.locator('.fmme [data-field=body]');
  assert.equal(await reply.isChecked(), false);
  await reply.locator('xpath=..').click();
  await field.waitFor();
  assert.equal((await field.innerText()).trim(), '', 'no words are put in the business\'s mouth');
  assert.ok(!state.phone.messaging.auto_reply_closed);
  await page.getByText('Nothing is sent until you write it.').first().waitFor();
  await field.click(); await page.keyboard.type('We open at 8.');
  for (let i = 0; i < 60 && state.phone.messaging.auto_reply_closed !== 'We open at 8.'; i++) await page.waitForTimeout(50);
  assert.equal(state.phone.messaging.auto_reply_closed, 'We open at 8.');
  assert.equal(await words.locator('xpath=..').locator('.fmst-fold.open').count(), 0, 'the note folds away once it is written');
  await reply.locator('xpath=..').click();
  for (let i = 0; i < 60 && state.phone.messaging.auto_reply_closed; i++) await page.waitForTimeout(50);
  assert.equal(state.phone.messaging.auto_reply_closed, '');
  await done();
});

test('call lists are put in order, and the next call has a time and a name', async () => {
  const state = start();
  state.lists = ['new-leads', 'estimates', 'past'].map((key, index) => ({ key, title:key, list_kind:'call', status:'active', icon:'fa-phone', sort_order:index * 10, description:'Kept', assigned_user_ids:[], assigned_role_ids:[] }));
  const { page, writes, go, done } = await openPage({ state }), order = () => page.locator('[data-call-lists] .fmas-open b').allTextContents();
  await go('lists');
  const grip = await page.locator('[data-grip]').nth(2).boundingBox(), first = await page.locator('[data-grip]').first().boundingBox();
  await page.mouse.move(grip.x + 8, grip.y + 10); await page.mouse.down(); await page.mouse.move(first.x + 8, first.y - 4, { steps:8 }); await page.waitForTimeout(80); await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-call-lists] .fmas-open b').textContent === 'past');
  assert.deepEqual(await order(), ['past', 'new-leads', 'estimates']);
  for (let i = 0; i < 60 && writes.length < 3; i++) await page.waitForTimeout(50);
  assert.deepEqual(state.lists.slice().sort((a, b) => a.sort_order - b.sort_order).map((one) => one.key), ['past', 'new-leads', 'estimates']);
  assert.ok(writes.every((one) => Object.keys(one.body).sort().join() === 'key,sort_order'), 'only the order is sent');
  await page.locator('[data-path=default_time]').fill('09:30'); await page.locator('[data-path=default_time]').press('Tab');
  await page.waitForFunction(() => window.savedWork?.default_time === '09:30');
  await page.locator('[data-path=default_title]').fill('Call them back'); await page.locator('[data-path=default_title]').press('Tab');
  await page.waitForFunction(() => window.savedWork?.default_title === 'Call them back');
  assert.ok(await fits(page));
  await done();
});

test('a call list is made, turned off, and stays turned off', async () => {
  const { page, state, go, wrote, done } = await openPage();
  await go('lists');
  await page.locator('[data-go="lists|new:"]').click();
  await page.locator('[data-path=title]').fill('Storm follow-ups'); await page.locator('[data-path=title]').press('Tab');
  await wrote(1);
  await page.locator('[data-back]').click();
  await page.locator('[data-go^="lists|"]', { hasText:'Storm' }).click();
  await page.locator('[data-path=live]').locator('xpath=..').click();
  await wrote(2);
  assert.equal(await page.locator('[data-path=live]').isChecked(), false, 'the switch stays where it was put');
  assert.equal(state.lists.find((one) => one.title === 'Storm follow-ups').status, 'archived');
  await done();
});

test('phone: the list, then the page; back goes one step at a time; nothing is wider than the screen', async () => {
  const { page, go, done } = await openPage({ width:360, height:740 });
  await page.locator('.fmst[data-size=small][data-at=list]').waitFor();
  for (const id of ['me', 'numbers', 'calls', 'inbox', 'texts', 'lists', 'layout']) {
    await go(id); assert.ok(await fits(page), id);
    await page.locator('[data-back]').click(); await page.locator('.fmst[data-at=list]').waitFor();
  }
  await go('numbers');
  await page.locator('[data-go^="numbers|line:"]').click();
  await page.locator('[data-path=label]').waitFor(); assert.ok(await fits(page), 'one number');
  assert.equal(await page.evaluate(() => window.settings.back()), true);
  await page.locator('[data-go="numbers|new:"]').waitFor();
  await done();
});

test('a project: its own window, as high as what is in it, and its answer is only its own', async () => {
  const { page, state, wrote, done } = await openPage({ options:{ only:'project', projectId:'p1' } });
  await page.locator('[data-seg=tell] [aria-checked=true]', { hasText:'Same as company' }).waitFor();
  assert.equal(await page.locator('.fmst-nav').isVisible(), false);
  assert.ok(await page.locator('.fmst').evaluate((frame) => frame.offsetHeight > 150 && frame.offsetHeight < 500));
  await page.locator('[data-value=all]').click(); await wrote(1);
  assert.deepEqual(state.project.notifications, { inherit:false, enabled:true, target_user_ids:[], target_role_ids:[] });
  await page.locator('[data-value=company]').click(); await wrote(2);
  assert.equal(state.project.notifications.inherit, true);
  assert.equal(await page.evaluate(() => FirstMateCommsSettings.sections().some((one) => one.id === 'project')), false, 'not a page of the settings');
  await done();
});

test('layout: each part is a tab, a line in the main menu, both or neither', async () => {
  const { page, go, done } = await openPage();
  await go('layout');
  const saved = (members, first) => page.waitForFunction(([members, first]) => JSON.stringify(window.savedLayout) === JSON.stringify({ default:first, members }), [members, first]);
  await page.locator('[data-path="at.manager.menu"]').locator('xpath=..').click();
  await saved({ inbox:'group', lists:'group', manager:'standalone' }, 'inbox');
  await page.locator('[data-seg=first] [data-value=lists]').click();
  await saved({ inbox:'group', lists:'group', manager:'standalone' }, 'lists');
  await page.locator('[data-path="at.lists.tab"]').locator('xpath=..').click();
  await saved({ inbox:'group', lists:'hidden', manager:'standalone' }, 'inbox');
  await done();
});

test('the Do not text list: a person puts a number back by confirming, and nobody can where STOP is final', async () => {
  const stopped = () => ({ ...start(), stopped:[{ phone_number:'+12065550123', source:'inbound_stop', evidence:{ keyword:'STOP' }, opted_out_at:'2026-12-20T10:00:00Z' }, { phone_number:'+12065550124', source:'manual_admin', evidence:{}, opted_out_at:'2026-12-21T10:00:00Z' }] });
  const { page, go, writes, wrote, done } = await openPage({ state:stopped(), width:390, height:780 });
  await page.evaluate(() => window.settings.go?.('texts'));
  if (!await page.locator('.fmst-view[data-page=texts]').count()) await go('texts');
  const list = page.locator('[data-stopped]');
  await list.getByRole('button', { name:'Resubscribe' }).nth(1).waitFor();
  assert.equal(await list.getByRole('button', { name:'Resubscribe' }).count(), 2);
  await list.getByRole('button', { name:'Resubscribe' }).first().click();
  const dialog = page.getByRole('dialog', { name:'Resubscribe to texts' });
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('radio', { name:'In writing' }).check();
  assert.ok(await fits(page));
  await dialog.getByRole('button', { name:'Resubscribe' }).click();
  await wrote(1);
  assert.deepEqual([writes[0].body.phone_numbers, writes[0].body.method], [['+12065550123'], 'written']);
  await page.waitForFunction(() => document.querySelectorAll('[data-stopped] [data-act=resubscribe]').length === 1);
  await done();
  const final = await openPage({ state:stopped(), off:['comms.sms_resubscribe'] });
  await final.go('texts');
  await final.page.locator('[data-stopped]').getByText('Replied STOP').waitFor();
  assert.equal(await final.page.locator('[data-act=resubscribe]').count(), 0);
  await final.done();
});
