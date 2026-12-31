import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { called, shoot, withBrowser } from './helpers/finance-app.mjs';
import { company, openDeveloper } from './helpers/developer-settings.mjs';

// Settings › Developer Settings (libraries/apps/settings/developer.js): every page saves itself, and says what else a switch moves.

const line = (page, key) => page.locator(`[data-feature="${key}"]`);
const box = (page, key) => line(page, key).locator('input[role=switch]');
const press = (page, key) => line(page, key).locator('.fmst-switch').click();
const said = (page, word) => page.locator('.fmst-said.on').getByText(word).waitFor();
const puts = (data) => data.calls.filter((call) => call.key === 'PUT capabilities').map((call) => call.body.values);
const act = (page, name) => page.locator(`[data-act="${name}"]`);

describe('Developer Settings', { concurrency:4 }, () => {
test('a feature is one switch that saves only itself', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openDeveloper(browser);
  assert.deepEqual(await page.locator('.fmst-group h3:visible').allTextContents(), ['Platform', 'Sales', 'Other']);
  assert.equal(await page.getByText('Trucks').count(), 0, 'Equipment sets its own');
  assert.equal(await page.getByText('View leads').count(), 0, 'a permission is not a feature');
  await press(page, 'other.loose');
  await said(page, 'Saved');
  assert.deepEqual(puts(data), [{ 'other.loose':false }]);

  // Its parts open under it: a number, choices, one of a few and one of many.
  await page.click('[data-parts="apps.crm"]');
  await line(page, 'crm.days').locator('input').fill('45');
  await called(data, 'PUT capabilities', { values:{ 'crm.days':45 } });
  await page.locator('[data-choices="crm.columns"] [data-choice="email"]').click();
  await called(data, 'PUT capabilities', { values:{ 'crm.columns':'name,phone,email' } });
  await line(page, 'platform.units').getByText('Metres').click();
  await called(data, 'PUT capabilities', { values:{ 'platform.units':'metres' } });
  await page.click('[data-pick="platform.button"]');
  await page.getByRole('option', { name:'Orders a report' }).click();
  await called(data, 'PUT capabilities', { values:{ 'platform.button':'report' } });
  assert.equal(await page.locator('[data-pick="platform.button"]').innerText(), 'Orders a report');
  assert.deepEqual(errors, []);
  await close();
}));

test('turning on brings what is needed, turning off asks when others stop', () => withBrowser(async (browser) => {
  const { page, data, close } = await openDeveloper(browser);
  await press(page, 'apps.coach');
  await called(data, 'PUT capabilities', { values:{ 'apps.coach':true, 'apps.phone':true } });
  await line(page, 'apps.coach').getByText('Also turned on Phone').waitFor();
  assert.equal(await box(page, 'apps.phone').isChecked(), true);

  await press(page, 'apps.phone');
  await page.getByText('Also stops Call coach').waitFor();
  assert.equal(puts(data).length, 1, 'nothing is saved before the answer');
  await page.click('[data-ask="keep"]');
  assert.equal(await box(page, 'apps.phone').isChecked(), true);
  await press(page, 'apps.phone');
  await page.click('[data-ask="off"]');
  await called(data, 'PUT capabilities', { values:{ 'apps.phone':false } });
  // What needed it keeps its own switch, says what is missing and brings it back.
  assert.equal(await box(page, 'apps.coach').isChecked(), true);
  await line(page, 'apps.coach').getByText('Needs Phone').waitFor();
  await line(page, 'apps.coach').getByText('Turn on').click();
  await line(page, 'apps.coach').getByText('Needs Phone').waitFor({ state:'detached' });
  assert.equal(data.values['apps.phone'], true);

  // Its own parts go with it without a question, and only the feature is sent.
  await press(page, 'apps.crm');
  await called(data, 'PUT capabilities', { values:{ 'apps.crm':false } });
  assert.equal(data.values['crm.lists'], true);
  await close();
}));

test('a save that is refused stays on screen and can be tried again; a find shows only what fits', () => withBrowser(async (browser) => {
  const data = company(); data.fail = 'Someone is working on it';
  const { page, close } = await openDeveloper(browser, { data });
  await press(page, 'other.loose');
  await said(page, 'Someone is working on it');
  assert.equal(await box(page, 'other.loose').isChecked(), false);
  assert.equal(data.values['other.loose'], true);
  await page.click('[data-again]');
  await said(page, 'Saved');
  assert.equal(data.values['other.loose'], false);

  await page.fill('[data-find]', 'power dial');
  await line(page, 'crm.dialer').waitFor();
  assert.deepEqual(await page.locator('[data-feature]:visible b').allTextContents(), ['CRM', 'Call lists', 'Power dialer']);
  await page.fill('[data-find]', 'nothing like it');
  await page.getByText('No features found').waitFor();
  await page.fill('[data-find]', '');
  await line(page, 'other.loose').waitFor();
  assert.equal(await line(page, 'crm.dialer').isVisible(), false);
  await close();
}));

test('apps are switched, set up, and placed; the links from before still open their page', () => withBrowser(async (browser) => {
  const { page, data, close } = await openDeveloper(browser, { section:'manage_apps' });
  assert.equal(await page.locator('[data-title]').innerText(), 'Apps');
  await line(page, 'apps.crm').getByText('Not set up yet').waitFor();
  await line(page, 'apps.crm').getByText('Set up', { exact:true }).click();
  assert.deepEqual(await page.evaluate(() => window.ran), [['apps.crm', { mode:'manage', source:'manage-apps' }]]);
  await page.evaluate(() => { window.setUp = 'complete'; dispatchEvent(new CustomEvent('fm:app-setup:updated')); });
  await line(page, 'apps.crm').getByText('Review setup').waitFor();
  await press(page, 'apps.phone');
  await called(data, 'PUT capabilities', { values:{ 'apps.phone':true } });

  await page.evaluate(() => handle.go('app_locations'));
  const place = (id) => page.locator(`[data-place-of="${id}"] [data-places]`), at = (id) => place(id).innerText(), move = async (id, name) => { await place(id).click(); await page.getByRole('option', { name, exact:true }).click(); };
  await place('portal.crm').waitFor();
  assert.deepEqual([await at('portal.crm'), await at('portal.phone'), await at('portal.team')], ['More apps', 'Hidden', 'Left column']);
  assert.equal(await place('portal.crm').getAttribute('data-places'), 'sidebar,more', 'an app without settings cannot be put there');
  await move('portal.team', 'Settings');
  await called(data, 'PUT app-flags', { app_placements:{ 'portal.crm':'more', 'portal.phone':'hidden', 'portal.team':'settings' } });
  data.fail = 'No';
  await move('portal.team', 'Left column');
  await said(page, 'No');
  assert.equal(await at('portal.team'), 'Settings');

  // Nothing to choose from while the list of apps is off.
  await page.evaluate(() => Portal.capabilities.update({ 'platform.more_apps':false }));
  await page.evaluate(() => handle.go('apps'));
  await act(page, 'more').click();
  await called(data, 'PUT capabilities', { values:{ 'platform.more_apps':true } });
  await line(page, 'apps.crm').waitFor();
  await close();
}));

test('a preset shows what it changes, any of it can be left out, and applying asks twice', () => withBrowser(async (browser) => {
  const { page, data, close } = await openDeveloper(browser, { section:'presets' });
  assert.match(await page.locator('[data-go="presets|sales"]').innerText(), /3 changes/);
  assert.match(await page.locator('[data-go="presets|same"]').innerText(), /In use/);
  await page.click('[data-go="presets|sales"]');
  assert.deepEqual(await page.locator('.fmst-group h3').allTextContents(), ['Turns on', 'Turns off', 'Changes']);
  await page.getByText('Shows a menu → Starts a project').waitFor();
  await page.uncheck('[data-take="other.loose"]');
  await act(page, 'apply').getByText('Apply 2 changes').waitFor();
  await act(page, 'apply').click();
  assert.equal(puts(data).length, 0);
  await act(page, 'apply').click();
  await called(data, 'PUT capabilities', { values:{ 'platform.button':'project', 'apps.phone':true } });
  await act(page, 'apply').getByText('Apply 1 change').waitFor();

  await page.locator('.fmst-row', { hasText:'New companies start with this' }).locator('.fmst-switch').click();
  await called(data, 'PUT capabilities/signup-preset', { preset_id:'sales' });
  await page.evaluate(() => handle.go('presets', 'new'));
  await act(page, 'create').click();
  await said(page, 'Name it first');
  await page.fill('[data-name]', 'Ours'); await page.fill('[data-about]', 'What we use');
  await act(page, 'create').click();
  assert.deepEqual((await called(data, 'POST capabilities/presets')).body, { name:'Ours', description:'What we use', from_current:true });
  await page.locator('[data-title]').getByText('Ours').waitFor();
  data.values['other.loose'] = false;
  await page.evaluate(() => Portal.capabilities.load({ refresh:true }).then(() => handle.go('presets', 'made')));
  await act(page, 'update').click(); await act(page, 'update').click();
  assert.equal((await called(data, 'PATCH capabilities/presets/made')).body.values['other.loose'], false);
  await page.locator('.fmst-tools').getByText('In use').waitFor();
  await act(page, 'delete').click(); await act(page, 'delete').click();
  await called(data, 'DELETE capabilities/presets/made');
  await page.locator('[data-go="presets|sales"]').waitFor();
  assert.equal(await page.locator('[data-go="presets|made"]').count(), 0);
  await close();
}));

test('permission sets: read, edited, copied, archived, and one to stand on', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openDeveloper(browser, { section:'permissions' });
  const allowed = (key) => page.locator(`[data-path="held.${key}"]`), flip = (key) => page.locator('.fmst-row', { has:allowed(key) }).locator('.fmst-switch').click();
  await page.click('[data-go="sets|me"]');
  await page.getByText('App off').waitFor();
  assert.equal(await page.getByRole('img', { name:'Yes' }).count(), 2);
  await page.click('[data-back]');
  await page.click('[data-go="sets|rep"]');
  assert.equal(await page.locator('.fmst-view input').count(), 0, 'one of ours is only read');

  await page.evaluate(() => handle.go('sets', 'mine'));
  assert.deepEqual([await allowed('view_leads').isChecked(), await allowed('make_calls').isChecked(), await allowed('older/thing').isChecked()], [true, false, true]);
  data.roles.find((one) => one.id === 'mine').revision = 4; // someone else saved in between
  await flip('crm/leads/own');
  await said(page, 'Saved');
  assert.deepEqual(data.roles.find((one) => one.id === 'mine').permissions, { view_leads:true, make_calls:false, 'older.thing':true, 'crm.leads.own':true });
  await flip('view_leads');
  await called(data, 'PATCH access/roles/mine', { permissions:{ make_calls:false, 'older.thing':true, 'crm.leads.own':true } });
  await page.locator('[data-path="name"]').fill('Late team');
  await called(data, 'PATCH access/roles/mine', { name:'Late team' });
  await page.locator('[data-title]').getByText('Late team').waitFor();

  await act(page, 'duplicate').click();
  await page.locator('[data-title]').getByText('Late team copy').waitFor();
  assert.deepEqual((await called(data, 'POST access/roles')).body.permissions, { make_calls:false, 'older.thing':true, 'crm.leads.own':true });
  await act(page, 'archive').click(); await act(page, 'archive').click();
  await page.locator('[data-go="sets|new"]').click();
  await page.fill('[data-name]', 'Fresh'); await act(page, 'create').click();
  await page.locator('[data-title]').getByText('Fresh').waitFor();

  // With full access every permission is on, and one can be taken out.
  await page.evaluate(() => handle.go('sets', 'everything'));
  await allowed('make_calls').waitFor();
  assert.equal(await allowed('make_calls').isChecked(), true);
  await flip('make_calls');
  await called(data, 'PATCH access/roles/everything', { permissions:{ '*':true, make_calls:false } });
  await act(page, 'switch').click();
  assert.deepEqual(data.my, ['admin']);
  await act(page, 'switch').click();
  await called(data, 'PATCH users/user_me/profile', { access_role_ids:['everything'] });
  await page.locator('.fmst-tools').getByText('Yours').waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

for (const [size, dark] of [['phone', false], ['phone', true], ['desktop', true]]) test(`it fits: ${size}${dark ? ', dark' : ''}`, () => withBrowser(async (browser) => {
  const { page, errors, close } = await openDeveloper(browser, { size, dark, section:'features' });
  await page.click('[data-parts="apps.crm"]');
  await shoot(page, `developer-features-${size}${dark ? '-dark' : ''}`);
  for (const [section, sub] of [['apps', ''], ['places', ''], ['presets', 'sales'], ['sets', 'mine']]) {
    await page.evaluate(([section, sub]) => handle.go(section, sub), [section, sub]);
    await page.waitForTimeout(150);
    await shoot(page, `developer-${section}-${size}${dark ? '-dark' : ''}`);
    assert.equal(await page.evaluate(() => { const view = document.querySelector('.fmst-view'); return view.scrollWidth <= view.clientWidth + 1; }), true, `${section} fits`);
  }
  assert.deepEqual(errors, []);
  await close();
}));
});
