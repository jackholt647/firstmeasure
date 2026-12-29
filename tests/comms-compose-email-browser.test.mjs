// GP-243: another tab starts a filled-in email in a project's Comms tab (the Customer portal tab's Email):
// Portal.modules.commsTab.composeEmail({ to, subject, body, button }) opens the new email with the link shown and sent
// as a button. Without email set up its setup starts, and the draft opens once that turned email on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openProjectTab, pane, send } from './helpers/comms-kit-page.mjs';

const URL_ = 'https://dev.1m8.ai/customer_portal/?id=abc-123';
const DRAFT = { to:'pat@example.com', subject:'Your project portal', body:'Here is your private portal for this project:', button:{ label:'Open your project portal', url:URL_ } };
const CONTACTS = [{ id:'c1', name:'Pat Example', email:'other@example.com', primary:true }];
let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

const compose = (page) => page.evaluate((draft) => Portal.modules.commsTab.composeEmail(draft), DRAFT);
const subject = (page) => pane(page).getByRole('textbox', { name:'Subject' });

test('composeEmail opens a filled-in new email with the link as a button, and sends it as one', async () => {
  const { page, server, errors, close } = await openProjectTab(browser, { contacts:CONTACTS });
  try {
    assert.equal(await compose(page), true);
    const link = pane(page).getByRole('link', { name:'Open your project portal' });
    await link.waitFor();
    assert.equal(await subject(page).inputValue(), 'Your project portal');
    assert.deepEqual(await pane(page).locator('.ck-chip').allInnerTexts(), ['pat@example.com'], 'to the address given, not the primary contact');
    assert.equal(await link.getAttribute('href'), URL_);
    assert.match(await link.getAttribute('style'), /display:\s*inline-block/, 'the link is drawn as a button');

    const held = server.hold(/POST messages/);
    await send(page).click();
    await held.arrived;
    const { body } = server.requests(/POST messages/)[0];
    assert.deepEqual(body.to, ['pat@example.com']);
    assert.equal(body.project_id, 'project_1');
    assert.equal(body.subject, 'Your project portal');
    assert.match(body.text, /Here is your private portal for this project:/);
    assert.match(body.html, new RegExp(`<a href="${URL_.replace(/[?.]/g, '\\$&')}"[^>]*style="display:inline-block;[^"]*background:#155eef`), 'the HTML part has the button');
    held.release();
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('without email set up, composeEmail starts its setup and opens the draft once email is on', async () => {
  const { page, server, errors, close } = await openProjectTab(browser, { contacts:CONTACTS, off:['apps.live_chat', 'comms.email'],
    before:() => { window.FirstMateGuides = { play:(id) => { window.did.push(['setup', id]); return new Promise((resolve) => { window.finishSetup = () => { window.__off.delete('comms.email'); window.dispatchEvent(new Event('fm:comms:setup-changed')); resolve({ status:'completed' }); }; }); } }; } });
  try {
    assert.equal(await compose(page), false);
    await page.waitForFunction(() => window.finishSetup);
    assert.deepEqual(await page.evaluate(() => window.did.filter(([kind]) => kind === 'setup')), [['setup', 'comms.setup']]);
    assert.equal(await subject(page).count(), 0, 'no form for an email that cannot be sent');
    await page.evaluate(() => window.finishSetup());
    await subject(page).waitFor();
    assert.equal(await subject(page).inputValue(), 'Your project portal');
    assert.deepEqual(await pane(page).locator('.ck-chip').allInnerTexts(), ['pat@example.com']);
    assert.equal(await pane(page).getByRole('link', { name:'Open your project portal' }).getAttribute('href'), URL_);
    assert.equal(server.requests(/POST messages/).length, 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
