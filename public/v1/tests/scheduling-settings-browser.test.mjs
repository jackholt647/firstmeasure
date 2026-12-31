import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Scheduling's settings (libraries/apps/scheduling/settings.js) on the settings kit: each change saves itself and names only
// itself, what cannot be saved says so, and a part that depends on a choice opens with it. What the actions then do is in
// scheduling-settings.test.ts and scheduling-settings-effects.test.ts.

const file = (path) => readFile(new URL(`../../libraries/${path}`, import.meta.url), 'utf8');
let browser, files;
before(async () => {
  browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true });
  files = { kit:await file('settings-kit/kit.js'), css:`${await file('settings-kit/kit.css')}\n${await file('apps/scheduling/settings.css')}`, page:await file('apps/scheduling/settings.js') };
});
after(() => browser?.close());

/** Runs in the page: what the published source and the actions answer. */
function stand({ empty }){
  const at = { start:'09:00', end:'17:00' }, config = { event_type_id:'', department_ids:[], timing_mode:'timed', duration_days:1, duration_minutes:60, window_minutes:60, slot_minutes:30, location:{ mode:'project', address:'' }, requirements:[], recurrence:null };
  const types = empty ? [] : [['sales', 'Sales visit'], ['repair', 'Repair'], ['install', 'Installation']].map(([id, label]) => ({ id, label, configuration:{ ...config, title:label } }));
  const now = { types, archived:[], departments:[], resources:empty ? [] : [{ id:'ana', key:'organization_user:ana', name:'Ana Ruiz', subject_type:'organization_user', department_ids:[] }], company_office:'', forms:{}, unstaffed:[], assignee_rules:[],
    rules:{ days:[1, 2, 3, 4, 5], ...at, by_day:Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [day, { ...at }])), different_by_day:false, limits_team:false, buffer_minutes:30, slot_minutes:30, min_notice_minutes:60, horizon_days:45, daily_limit:0, hold_back_count:0, hold_back_percent:0, travel:{ enabled:false, average_speed_mph:28, multiplier:1.25, minimum_minutes:10, default_minutes:20, slack_minutes:5 }, overlap:'warn', assignment:{} },
    rescheduling:{ can_move:true, can_cancel:false, portal:true, replies:false, agent_read:false, agent_write:false, change_notice_minutes:1440, max_changes:3, hold_minutes:5, approval:'automatic', tell_customer:'none', tell_team:true, review_todo:true, review_role_ids:[], messages:{}, message_defaults:{} } };
  const rule = { mode:'days_before', time_of_day:'15:00', offset_minutes:120, days_before:1, earliest_hour:8, latest_hour:20 };
  const messages = { enabled:true, default_required:true, channels:{ sms:true, email:false }, include_portal_link:false, no_response_action:'notify_staff', confirmation_deadline_minutes_before:0, response_window_hours:24, schedule:rule, reminder:{ enabled:false, channels:{ sms:true, email:false }, schedule:rule }, messages:{}, visibility:{ mode:'everyone', role_ids:[] }, revision:1 };
  const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a || {}), ...Object.keys(b)])].map((key) => [key, b[key] === undefined ? a[key] : plain(b[key]) && plain(a?.[key]) ? merge(a[key], b[key]) : b[key]]));
  const does = {
    'scheduling.rules.save':(input) => ({ rules:now.rules = merge(now.rules, input) }),
    'scheduling.rescheduling.save':(input) => ({ rescheduling:now.rescheduling = merge(now.rescheduling, input) }),
    'scheduling.messages.save':(input) => ({ settings:Object.assign(messages, merge(messages, input)), revision:2 }),
    'scheduling.types.save':(input) => { let type = now.types.find((one) => one.id === input.id); if (!type) now.types.push(type = { id:'new-one', configuration:config }); const texts = merge(type.configuration, input.configuration || {}).customer_texts; if (texts?.confirm === null) delete texts.confirm; Object.assign(type, merge(type, input), { configuration:{ ...merge(type.configuration, input.configuration || {}), ...(texts ? { customer_texts:texts } : {}) } }); return JSON.parse(JSON.stringify({ type, types:now.types, archived:[] })); },
    'comms.setup.status':() => ({ phone:{ texts:true, channels:{ texts:'ready' } }, email:{ on:true } })
  };
  window.calls = []; window.refuse = '';
  window.__APP = { userOrgId:'org_1', userBranchId:'default' };
  window.Portal = { can:() => true, util:{ mayUse:() => true } };
  window.PlatformAPI = {
    publication:{ read:async (_org, { export:name }) => ({ status:'ready', value:JSON.parse(JSON.stringify(name === 'messages' ? messages : now)) }), invoke:async (_org, action, _target, input) => { if (action !== 'comms.setup.status') { calls.push([action, input]); if (refuse) throw new Error(refuse); } return { value:JSON.parse(JSON.stringify(does[action](input))) }; } },
    workforce:{ configuration:async () => ({}), accessRoles:async () => ({ roles:[{ id:'manager', name:'Manager' }] }) }, request:async () => ({ settings:{} })
  };
  window.FirstMateMessageEditor = { places:{ confirmation:() => ({}), visitReminder:() => ({}), onMyWay:() => ({}), visitChange:() => ({}) }, mount:() => ({ destroy(){}, refresh(){} }) };
}
async function open({ page:to = 'rules', sub = '', width = 1000, empty = false, weather = '' } = {}){
  const context = await browser.newContext({ viewport:{ width, height:900 }, locale:'en-US', reducedMotion:'reduce' }), page = await context.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.setContent(`<!doctype html><html lang="en"><head><style>*{box-sizing:border-box}html,body{height:100%;margin:0}#host{height:100%}button{border:0;background:none;font:inherit}${files.css}</style></head><body><div id="host"></div></body></html>`);
  await page.evaluate(stand, { empty });
  if (weather) await page.evaluate(weather);
  for (const content of [files.kit, files.page]) await page.addScriptTag({ content });
  await page.evaluate(([section, sub]) => { window.shown = FirstMateSchedulingSettings.mount(document.getElementById('host'), { section, page:sub }); }, [to, sub]);
  await page.waitForSelector(`.fmst-view[data-page="${to}"] .fmst-group, .fmst-view[data-page="${to}"] .fmst-empty, .fmst-view[data-page="${to}"] .fmss-line`);
  const row = (words) => page.locator('.fmst-view .fmst-row').filter({ hasText:words }).first();
  return { page, errors, row, last:() => page.evaluate(() => calls.at(-1)), count:() => page.evaluate(() => calls.length), said:(state) => page.locator(`.fmst-said.on.${state}`).waitFor(), pick:(words) => page.locator('.fmst-menu button').filter({ hasText:words }).first().click(), close:() => context.close() };
}

test('a change names only itself, 0 stays 0, and a refused save never says Saved', async () => {
  const at = await open(), between = at.row('Time between visits').locator('input');
  await between.fill('0'); await between.blur(); await at.said('saved');
  assert.deepEqual(await at.last(), ['scheduling.rules.save', { buffer_minutes:0 }]);
  assert.equal(await between.inputValue(), '0');
  await at.page.evaluate(() => { refuse = 'Something is down.'; });
  await at.row('Double booking').getByText('Block').click(); await at.said('failed');
  assert.match(await at.page.locator('.fmst-said').innerText(), /Something is down\./);
  assert.equal(await at.page.locator('.fmst-said.saved').count(), 0);
  await at.page.evaluate(() => { refuse = ''; });
  await at.page.locator('[data-again]').click(); await at.said('saved');
  assert.deepEqual(await at.last(), ['scheduling.rules.save', { overlap:'block' }], 'what was chosen is still there to save');
  const before = await at.count();
  await at.page.locator('[data-path=end]').fill('06:00'); await at.said('wait');
  assert.equal(await at.count(), before, 'hours that end before they start are not sent');
  assert.deepEqual(at.errors, []); await at.close();
});

test('a length is said as it counts: 1 hour, 2 hours', async () => {
  const at = await open(), soonest = at.row('No sooner than');
  assert.match(await soonest.innerText(), /hour(?!s)/);
  await soonest.locator('input').fill('2');
  assert.match(await soonest.innerText(), /hours/);
  await soonest.locator('input').blur(); await at.said('saved');
  assert.deepEqual(await at.last(), ['scheduling.rules.save', { min_notice_minutes:120 }]);
  await at.close();
});

test('the page shows what the save came to: nowhere to do it is also no moving and no cancelling', async () => {
  const at = await open({ page:'rescheduling' }), on = (words) => at.row(words).locator('input').isChecked();
  await at.page.evaluate(() => { const invoke = PlatformAPI.publication.invoke; PlatformAPI.publication.invoke = async (...args) => { const [, action, , input] = args; return invoke(args[0], action, args[2], action === 'scheduling.rescheduling.save' && input.portal === false ? { ...input, can_move:false, can_cancel:false } : input); }; });
  assert.equal(await on('Move a visit'), true);
  await at.row('In their portal').locator('.fmst-switch').click(); await at.said('saved');
  assert.equal(await on('Move a visit'), false);
  assert.equal(await at.page.locator('[data-when="any"].open').count(), 0, 'and what depends on it folds away');
  assert.deepEqual(at.errors, []); await at.close();
});

test('how a type repeats is kept while the switch is off', async () => {
  const at = await open({ page:'types', sub:'repair' }), every = at.page.locator('[data-path="configuration.recurrence.interval"]'), repeats = at.row('Repeats').locator('.fmst-switch');
  await repeats.click(); await at.said('saved');
  await every.fill('3'); await every.blur(); await at.said('saved');
  await repeats.click(); await at.page.waitForFunction(() => calls.at(-1)[1].configuration?.recurrence === null);
  await repeats.click(); await at.page.waitForFunction(() => calls.at(-1)[1].configuration?.recurrence);
  assert.equal((await at.last())[1].configuration.recurrence.interval, 3);
  assert.deepEqual(at.errors, []); await at.close();
});

test('another address opens its field, and nothing is saved until there is one', async () => {
  const at = await open({ page:'types', sub:'repair' }), address = at.page.locator('[data-path="configuration.location.address"]');
  assert.equal(await address.isVisible(), false);
  await at.row(/^Place/).locator('button').click(); await at.pick('Another address');
  await address.waitFor({ state:'visible' }); await at.said('wait');
  assert.equal(await at.count(), 0);
  await address.fill('9 Dock Road'); await address.blur(); await at.said('saved');
  assert.deepEqual(await at.last(), ['scheduling.types.save', { id:'repair', configuration:{ location:{ mode:'custom', address:'9 Dock Road' } } }]);
  assert.deepEqual(at.errors, []); await at.close();
});

test('which types are asked to confirm: a type that says what the company says follows the company', async () => {
  const at = await open({ page:'messages', sub:'confirm' }), chips = at.page.locator('[data-part=asks]'), pressed = () => chips.locator('button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-pressed') === 'true'));
  assert.equal(await chips.isVisible(), false, 'nothing to choose while every visit is asked');
  await at.page.getByText('Some types', { exact:true }).click(); await chips.waitFor({ state:'visible' });
  assert.deepEqual(await pressed(), [false, false, false]);
  await at.said('saved');
  await chips.getByText('Repair').click(); await at.page.waitForFunction(() => calls.length === 2);
  assert.deepEqual(await at.last(), ['scheduling.types.save', { id:'repair', configuration:{ customer_texts:{ confirm:true } } }]);
  assert.deepEqual(await pressed(), [false, true, false]);
  await chips.getByText('Repair').click(); await at.page.waitForFunction(() => calls.length === 3);
  assert.equal((await at.last())[1].configuration.customer_texts.confirm, null);
  await at.page.getByText('Every visit', { exact:true }).click();
  assert.deepEqual(await pressed(), [true, true, true]);
  assert.deepEqual(at.errors, []); await at.close();
});

test('an empty company, older names, and Weather only when it is there', async () => {
  const at = await open({ page:'types', empty:true });
  await at.page.getByText('No appointment types yet').waitFor();
  assert.deepEqual(await at.page.evaluate(() => ['presets', 'availability', 'assignment', 'capacity', 'confirmations'].map(FirstMateSchedulingSettings.resolve)), ['types', 'rules', 'rules', 'rules', 'messages']);
  assert.deepEqual(await at.page.evaluate(() => shown.pages().map((one) => one.id)), ['types', 'rules', 'messages', 'rescheduling']);
  assert.deepEqual(at.errors, []); await at.close();
  const windy = await open({ weather:`window.FirstMateWeather = { settingsPage(S){ S.define({ id:'weather', icon:'fa-cloud', title:() => 'Weather', draw:() => '<p>Limits</p>' }); } }` });
  assert.deepEqual(await windy.page.evaluate(() => shown.pages().map((one) => one.id)), ['types', 'rules', 'messages', 'rescheduling', 'weather']);
  await windy.close();
});

test('on a phone nothing is wider than the page, and the days are one line', async () => {
  for (const [page, sub] of [['types', 'repair'], ['rules', ''], ['messages', ''], ['messages', 'confirm'], ['rescheduling', '']]) {
    const at = await open({ page, sub, width:360 });
    assert.equal(await at.page.evaluate(() => { const view = document.querySelector('.fmst-view'); return view.scrollWidth - view.clientWidth; }), 0, `${page} ${sub}`);
    if (page === 'rules') assert.equal(new Set(await at.page.locator('.fmss-days button').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)))).size, 1);
    assert.deepEqual(at.errors, []); await at.close();
  }
});
