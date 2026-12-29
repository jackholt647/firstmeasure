// GP-234: a project's Comms tab has one Send button. Its menu lists the channels the person has (Email, Text, Call) and
// each opens that channel's own new message at once, to the project's primary contact: a new email, a new text, or the
// project's call tray. On a phone the header stays one row and nothing overflows.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { did, launch, openProjectTab, pane, start } from './helpers/comms-kit-page.mjs';

const CONTACTS = [{ id:'c1', name:'Pat Example', email:'pat@example.com', phone:'+12065550123', primary:true }];
let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

const sendButton = (page) => page.getByRole('button', { name:'Send', exact:true }).first();
const channels = (page) => page.getByRole('menuitem').allInnerTexts().then((all) => all.map((name) => name.trim()));
/** The address each person in the To line would be written to. */
const to = (page) => pane(page).locator('.ck-chip').evaluateAll((chips) => chips.map((chip) => `${chip.innerText.trim()} ${chip.title || chip.dataset.fmTooltip}`));

test('Send opens a new email, a new text or the call tray, to the project\'s contact', async () => {
  const { page, errors, close } = await openProjectTab(browser, { contacts:CONTACTS });
  try {
    await page.waitForFunction(() => Portal.CommsTab.context().mounted);
    await sendButton(page).click();
    assert.deepEqual(await channels(page), ['Email', 'Text', 'Call']);
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem').first().waitFor({ state:'detached' });

    await start(page, 'Email');
    await pane(page).getByRole('textbox', { name:'Subject' }).waitFor();
    await page.getByRole('menuitem').first().waitFor({ state:'detached' }); // a pick closes the menu
    assert.deepEqual(await to(page), ['Pat Example pat@example.com']);

    await start(page, 'Text');
    await page.waitForFunction(() => Portal.CommsTab.context().comms_new_message === 'sms');
    assert.equal((await to(page)).length, 1);
    assert.match((await to(page))[0].replace(/\D/g, ''), /2065550123$/);

    await start(page, 'Call');
    await page.waitForFunction(() => window.did.some(([kind]) => kind === 'call'));
    assert.deepEqual(await did(page, 'call'), [[{ project_id:'project_1' }]]);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('Send lists only the channels the person has, and fits a phone header', async () => {
  const { page, errors, close } = await openProjectTab(browser, { viewport:{ width:390, height:844 }, touch:true, off:['apps.live_chat', 'comms.sms'], contacts:CONTACTS });
  try {
    await sendButton(page).click();
    assert.deepEqual(await channels(page), ['Email', 'Call']);
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem').first().waitFor({ state:'detached' });
    const header = page.locator('header').filter({ has:page.getByRole('heading', { name:'Comms' }) });
    const middles = await header.locator('h2, button').filter({ visible:true }).evaluateAll((parts) => parts.map((part) => { const box = part.getBoundingClientRect(); return box.top + box.height / 2; }));
    assert.ok(middles.length >= 3, `its title, Send and settings (${await header.innerHTML()})`);
    assert.ok(Math.max(...middles) - Math.min(...middles) < 2, `one row (${middles})`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing overflows sideways');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
