import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';
import { startServer, seedLeads, openPage, openSettings, shot } from './helpers/views-settings.mjs';

// Views' settings (GP-792, docs/architecture/crm.md "Settings"): four pages on the settings kit, against the real server.
// Every page: what is on it, that a change is saved by itself and is there after opening it again, two people at once, a phone.
// VIEWS_SHOTS=<folder> keeps pictures.
// CHROME_PATH=... node --experimental-sqlite --import tsx --test --test-force-exit tests/crm-settings-browser.test.mjs

let server, browser;
before(async () => { server = await startServer(); await seedLeads(server); browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true }); });
after(async () => { await browser?.close(); await server?.stop(); });

const routes = async () => (await server.crm('GET', 'lead-routes?branch_id=default')).lead_routes;
const sources = async () => (await server.crm('GET', 'sources?leads=1')).sources;
const windows = async () => (await server.crm('GET', 'rescission')).rescission;
const contactRules = async () => (await server.crm('GET', 'contact-rules')).contact_rules.rules;
/** What is stored, once it is what it should be. */
async function until(read, check, about){
  let last;
  for (let tries = 0; tries < 60; tries += 1) { last = await read(); if (check(last)) return last; await new Promise((go) => setTimeout(go, 100)); }
  assert.fail(`${about}: ${JSON.stringify(last).slice(0, 900)}`);
}
const menu = (page) => page.locator('.fmst-menu:not(.is-leaving)');
/** Opens a menu of the kit and takes an item; one that stays open (several may be chosen) is closed after. */
async function choose(page, opener, ...names){
  await opener.scrollIntoViewIfNeeded(); await page.waitForTimeout(60);
  await opener.click();
  for (const name of names) await menu(page).getByRole('option', { name }).first().click();
  await page.waitForTimeout(60);
  if (await menu(page).count()) { await page.keyboard.press('Escape'); await menu(page).waitFor({ state:'detached' }); }
}
const line = (page, name) => page.locator('.vws-line').filter({ hasText:name }).first();
const saved = (page) => page.locator('.fmst-said').getByText('Saved').waitFor();

test('Who gets leads: a rule is made, changed on its row, tried, moved, turned off and removed', async () => {
  const { page, errors, close } = await openPage(browser, server);
  await openSettings(page, 'leads');
  assert.deepEqual(await page.locator('.fmst-nav button').allInnerTexts(), ['Who gets leads', 'Lead sources', 'Forms', 'Cancellations']);
  assert.equal(await page.locator('.fmst').getByRole('button', { name:/^Save/ }).count(), 0, 'nothing here has a Save button');
  const rows = () => page.locator('.vws-line [data-do=people]').count();
  const had = await rows();
  assert.equal(await line(page, 'Everyone else').locator('.vws-grip').count(), 0, 'Everyone else stays last');

  // A source, a city, two people taking turns, a pipeline.
  await choose(page, page.locator('[data-act=new]'), 'Google Ads');
  await until(routes, (now) => now.routes.length === had, 'the rule is added before Everyone else');
  const google = line(page, 'Google Ads');
  await choose(page, google.locator('[data-do=people]'), 'Maria Lopez', 'Dev Patel');
  await google.getByText('taking turns').waitFor();
  await google.locator('[data-do=add]').click();
  await menu(page).getByRole('option', { name:'City' }).click();
  await menu(page).locator('input').fill('Austin');
  await menu(page).getByRole('option', { name:/Austin/ }).first().click();
  await page.keyboard.press('Escape');
  await choose(page, google.locator('[data-do=pipeline]'), 'Insurance roof sale');
  await choose(page, google.locator('[data-do=tell]'), 'Sam Carter');
  await google.locator('[data-do=call]').click();
  const made = (await until(routes, (now) => now.routes.at(-1)?.tell && now.routes.at(-1).call === false && now.routes.at(-1).template_id === 'insurance_roof_sale', 'the row is saved')).routes.at(-1);
  assert.deepEqual(made.user_ids, [server.people.maria, server.people.dev]);
  assert.deepEqual(made.when.map((one) => [one.field, one.value]), [['lead_source.source_id', ['google_ads']], ['place.city', ['Austin']]]);
  assert.deepEqual(made.tell.user_ids, [server.people.sam]);
  await saved(page);
  await shot(page, 'leads');

  // Try it: a Google lead in Austin follows the row, one from anywhere else does not.
  await choose(page, page.locator('[data-do=try-source]'), 'Google Ads');
  await page.locator('.vws-line.is-hit').waitFor();
  await choose(page, page.locator('[data-do=try-city]'), 'Austin');
  await page.locator('.vws-line.is-hit').filter({ hasText:'Google Ads' }).waitFor();
  assert.match(await page.locator('.vws-try').innerText(), /Maria Lopez|Dev Patel/);
  await choose(page, page.locator('[data-do=try-city]'), /anywhere/);
  await page.locator('.vws-line.is-hit').filter({ hasText:'Everyone else' }).waitFor();

  // The first match wins: moved with the keyboard and by dragging.
  if (had > 1) {
    const grip = google.locator('.vws-grip'), from = await grip.boundingBox(), first = await page.locator('.vws-line').first().boundingBox();
    await page.mouse.move(from.x + 6, from.y + 8); await page.mouse.down(); await page.mouse.move(from.x + 6, first.y + 20, { steps:8 }); await page.mouse.move(from.x + 6, first.y + 2, { steps:3 }); await page.mouse.up();
    await until(routes, (now) => now.routes[0].id === made.id, 'dragged to the top');
  }

  // Its own page: the rest of what a rule can do.
  await google.locator('[data-do=detail]').click();
  await page.locator('[data-path$=".title"]').waitFor();
  await page.locator('[data-seg$=".method"] [data-value=weighted]').click();
  await page.locator('[data-weights] input').first().fill('70');
  await page.locator('[data-path$=".title"]').fill('Austin ads');
  await choose(page, page.locator('[data-act=stage]'), 'Inspection');
  await until(routes, (now) => { const one = now.routes.find((had) => had.id === made.id); return one.method === 'weighted' && one.weights[server.people.maria] === 70 && one.title === 'Austin ads' && one.stage_id; }, 'share, name and stage');
  await shot(page, 'leads-detail');
  await page.locator('[data-path$=".on"]').click({ force:true });
  await until(routes, (now) => now.routes.find((one) => one.id === made.id).on === false, 'off');
  await page.locator('.fmst-btn.danger').scrollIntoViewIfNeeded();
  await page.locator('.fmst-btn.danger').click(); await page.locator('.fmst-btn.sure').click();
  await until(routes, (now) => !now.routes.some((one) => one.id === made.id), 'removed');
  await page.locator('[data-act=new]').waitFor();
  assert.equal(await rows(), had);
  assert.deepEqual(errors, []);
  await close();
});

test('Who gets leads: limits, calls and lead score', async () => {
  const { page, errors, close } = await openPage(browser, server);
  await openSettings(page, 'leads', 'limits');
  await choose(page, page.locator('[data-act=max_open_leads], [data-number=max_open_leads]').first(), /^10/);
  await choose(page, page.locator('[data-act=reassign_after_minutes], [data-number=reassign_after_minutes]').first(), '30 min');
  await until(routes, (now) => now.limits.max_open_leads === 10 && now.limits.reassign_after_minutes === 30, 'limits');
  await shot(page, 'limits');
  await page.locator('.fmst-back').click();
  await page.getByText('10 open each').waitFor();
  await page.locator('[data-go="leads|calls"]').click();
  await page.locator('[data-seg="limits.known_contacts"] [data-value=new_lead]').click();
  await until(routes, (now) => now.limits.known_contacts === 'new_lead', 'calls from someone known');
  await page.locator('.fmst-back').click();
  await page.locator('[data-go="leads|score"]').click();
  await page.locator('[data-act=score-add]').click();
  await menu(page).getByRole('option').first().click();
  await page.locator('.vws-score').first().waitFor();
  await page.locator('.vws-score input[type=number]').first().fill('25');
  await until(routes, (now) => now.score.enabled && now.score.rules[0]?.points === 25, 'lead score');
  await shot(page, 'score');
  assert.deepEqual(errors, []);
  await close();
});

test('Two people change the rules at once: both changes are kept', async () => {
  const one = await openPage(browser, server), two = await openPage(browser, server);
  await Promise.all([openSettings(one.page, 'leads'), openSettings(two.page, 'leads')]);
  await choose(one.page, line(one.page, 'Everyone else').locator('[data-do=people]'), 'Maria Lopez');
  await until(routes, (now) => now.everyone.user_ids.length === 1, 'the first person’s change');
  await choose(two.page, two.page.locator('[data-act=new]'), 'Referral');
  const both = await until(routes, (now) => now.routes.some((route) => route.when.some((when) => [].concat(when.value).includes('referral'))), 'the second person’s change');
  assert.deepEqual(both.everyone.user_ids, [server.people.maria], 'and the first is still there');
  await line(two.page, 'Everyone else').getByText('Maria Lopez').waitFor();
  assert.deepEqual([...one.errors, ...two.errors], []);
  await one.close(); await two.close();
});

test('Lead sources: add, add inside, rename, spend, matching, turn off, merge and remove in place', async () => {
  const { page, errors, close } = await openPage(browser, server);
  await openSettings(page, 'sources');
  const row = (name) => page.locator('.vws-source').filter({ has:page.getByRole('button', { name, exact:true }) });
  const more = (name) => row(name).locator('[data-do=more]');
  assert.equal(await row('Google Ads').locator('.vws-count').innerText(), String((await sources()).find((one) => one.id === 'google_ads').leads), 'how many leads each brought');

  await page.locator('[data-act=source-new]').click();
  await page.locator('[data-new]').fill('Radio'); await page.keyboard.press('Enter');
  await row('Radio').waitFor();
  await choose(page, more('Radio'), 'Add one inside');
  await page.locator('[data-new]').fill('Morning show'); await page.keyboard.press('Enter');
  const radio = (await until(sources, (all) => all.some((one) => one.label === 'Morning show'), 'added inside')).find((one) => one.label === 'Radio').id;
  assert.equal((await sources()).find((one) => one.label === 'Morning show').parent_id, radio);
  await row('Morning show').locator('.vws-title').click();
  await page.locator('[data-name]').fill('Drive time'); await page.keyboard.press('Enter');
  await until(sources, (all) => all.some((one) => one.label === 'Drive time'), 'renamed');

  await row('Radio').locator('[data-spend]').fill('1,200.50'); await page.keyboard.press('Enter');
  const spend = await until(async () => (await server.crm('GET', 'spend')).spend, (all) => all.some((one) => one.source_id === radio), 'spend');
  assert.equal(spend.find((one) => one.source_id === radio).amount_cents, 120050);
  await shot(page, 'sources');

  // Its own page: what makes a lead from here.
  await row('Drive time').locator('[data-do=detail]').click();
  await page.locator('[data-label]').waitFor();
  await page.getByRole('button', { name:'Condition' }).click();
  await menu(page).getByRole('option', { name:/campaign/i }).first().click();
  await page.locator('[data-conditions] input').last().fill('drive'); await page.keyboard.press('Tab');
  await until(sources, (all) => JSON.stringify(all.find((one) => one.label === 'Drive time').rules).includes('drive'), 'matching rules');
  await shot(page, 'source-detail');
  await page.locator('.fmst-back').click();

  await choose(page, more('Drive time'), 'Turn off');
  await until(sources, (all) => all.find((one) => one.label === 'Drive time').active === false, 'off');
  await more('Radio').click();
  await menu(page).getByRole('option', { name:'Merge into' }).click();
  await menu(page).getByRole('option', { name:'Yard signs' }).click();
  await until(sources, (all) => !all.some((one) => one.id === radio) && all.find((one) => one.label === 'Drive time').parent_id === 'yard_signs', 'merged, with what was inside it');
  await row('Radio').waitFor({ state:'detached' });
  await choose(page, more('Drive time'), 'Remove');
  await until(sources, (all) => !all.some((one) => one.label === 'Drive time'), 'removed');
  assert.deepEqual(errors, []);
  await close();
});

test('Cancellations: on or off, a window for a state, days and what counts', async () => {
  const { page, errors, close } = await openPage(browser, server);
  await openSettings(page, 'cancellations');
  if (!await page.locator('[data-path=enabled]').isChecked()) await page.locator('[data-path=enabled]').click({ force:true });
  await choose(page, page.locator('[data-act=window-new]'), 'Alaska');
  if (await page.locator('.fmst-back').isVisible()) await page.locator('.fmst-back').click();
  const row = line(page, 'Alaska');
  await row.locator('input').first().fill('5');
  await until(windows, (now) => now.rules.some((one) => one.days === 5 && JSON.stringify(one.conditions).includes('"AK"')), 'the window and its days');
  await choose(page, row.locator('[data-do=count]'), 'weekdays');
  await until(windows, (now) => now.rules.find((one) => one.days === 5).count === 'weekdays', 'how days are counted');
  await shot(page, 'cancellations');
  await row.locator('[data-do=where], [data-do=detail]').first().click();
  await page.locator('[data-act=window-off]').click(); await page.locator('.fmst-btn.sure').click();
  await until(windows, (now) => !JSON.stringify(now.rules).includes('"AK"'), 'removed');
  assert.deepEqual(errors, []);
  await close();
});

test('Forms: the forms page fits the kit, on a desktop and a phone', async () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const { page, errors, close } = await openPage(browser, server, { width, height });
    await openSettings(page, 'forms');
    await page.locator('.vws-forms').getByText('Contact form').first().waitFor();
    const inside = await page.locator('.vws-forms').evaluate((el) => { const view = el.closest('.fmst-view').getBoundingClientRect(), own = el.getBoundingClientRect(); return [own.left - view.left, view.right - own.right]; });
    assert.ok(inside[0] >= 12 && inside[1] >= 12, `room at both sides: ${inside}`);
    await shot(page, `forms-${width}`);
    assert.deepEqual(errors, []);
    await close();
  }
});

test('A contact automation is made, saved by itself, and removed', async () => {
  const { page, errors, close } = await openPage(browser, server);
  await page.evaluate(async () => { const S = await window.FirstMateViewsSettingsLoad(); const host = document.getElementById('main'); window.__closed = []; S.mount(host, { orgId:window.__APP.orgId, branchId:'default', only:'contact_automation', section:'contact_automation', page:'new', onClosed:(how) => window.__closed.push(how) }); });
  await page.locator('[data-act=trigger]').waitFor();
  const before = (await contactRules()).length;
  assert.equal(await page.locator('[data-remove]').isVisible(), false, 'nothing to remove yet');
  await choose(page, page.locator('[data-act=trigger]'), /date/i);
  await page.locator('[data-path=days]').fill('2');
  await page.locator('[data-seg=side] [data-value=before]').click();
  await choose(page, page.locator('[data-act=action-add]'), 'Text the contact');
  const words = page.locator('[data-write="0"] [role=textbox]');
  await words.waitFor();
  assert.ok((await words.boundingBox()).width > 120, 'there is room to write');
  assert.equal((await contactRules()).length, before, 'a message without words is not saved');
  await words.click(); await page.keyboard.type('Happy birthday');
  await choose(page, page.locator('[data-act=action-add]'), 'Create a to-do');
  await page.locator('[data-write="1"] [role=textbox]').click(); await page.keyboard.type('Send a card');
  const made = (await until(contactRules, (all) => all.length === before + 1 && all.at(-1).actions[1]?.title === 'Send a card', 'saved')).at(-1);
  assert.deepEqual([made.trigger.kind, made.trigger.offset_days, made.actions[0].text], ['date', -2, 'Happy birthday']);
  await shot(page, 'contact-automation');
  await page.locator('[data-act=rule-off]').scrollIntoViewIfNeeded();
  await page.locator('[data-act=rule-off]').click(); await page.locator('.fmst-btn.sure').click();
  await until(contactRules, (all) => all.length === before, 'removed');
  assert.deepEqual(await page.evaluate(() => window.__closed), [{ removed:true }]);
  assert.deepEqual(errors, []);
  await close();
});

test('On a phone: the list of pages, then a page; nothing is wider than the screen', async () => {
  const { page, errors, close } = await openPage(browser, server, { width:390, height:844, theme:'dark' });
  for (const [section, sub] of [['leads', ''], ['leads', '*'], ['leads', 'limits'], ['leads', 'calls'], ['leads', 'score'], ['sources', ''], ['sources', 'google_ads'], ['cancellations', '']]) {
    await openSettings(page, section, sub);
    const wide = await page.evaluate(() => { const view = document.querySelector('.fmst-view'); return [document.documentElement.scrollWidth, view.scrollWidth - view.clientWidth]; });
    assert.ok(wide[0] <= 390 && wide[1] <= 1, `${section} ${sub}: ${wide}`);
    await shot(page, `phone-${section}-${sub.replace('*', 'else') || 'main'}`);
    await page.locator('[data-settings-modal-close]').click();
    await page.locator('.fm-settings-modal').waitFor({ state:'detached' });
  }
  await openSettings(page, 'sources');
  await page.locator('.vws-source .vws-title').filter({ hasText:'Google Ads' }).tap();
  await page.locator('[data-label]').waitFor();
  await page.locator('.fmst-back').tap();
  await page.locator('.vws-source').first().waitFor();
  await page.locator('.fmst-back').tap();
  await page.locator('.fmst-nav').getByText('Cancellations').tap();
  await page.locator('[data-path=enabled]').waitFor();
  assert.deepEqual(errors, []);
  await close();
});

test('Without the permission there is no page to open', async () => {
  const { page, close } = await openPage(browser, server, { init:'window.__off=["crm.sources","crm.rescission"]' });
  await openSettings(page, 'leads');
  assert.deepEqual(await page.locator('.fmst-nav button').allInnerTexts(), ['Who gets leads', 'Forms'], 'a page whose switch is off is not listed');
  await close();
});
