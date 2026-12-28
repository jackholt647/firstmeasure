// GP-687: the Communications tab on a phone and its assistant. The portal's header search is hidden there
// (Portal.topbar.hidePhoneSearch), because the inbox searches its own conversations; there is no Comms AI of its own: the
// page's assistant is told what the inbox shows and reads it through the published comms actions. An email that has
// only HTML shows its words. (That the inbox takes the form of its own width is in comms-kit-browser.test.mjs.)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conversation, did, inbound, launch, names, openKit, openPortalTab, openRow, pane, row, rows } from './helpers/comms-kit-page.mjs';

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const PHONE = { viewport:{ width:390, height:844 }, touch:true };
const conversations = () => [
  conversation('c1', 'sms', { name:'Pat Customer', address:'+12065550100', messages:[inbound('Hello there', 30)] }),
  conversation('e1', 'email', { name:'Ada Lane', address:'ada@example.com', subject:'Roof quote', messages:[inbound('Thanks', 60)] })
];
let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

test('no assistant of its own: nothing asks an AI here, and the page\'s assistant is told what is on screen', async () => {
  const { page, errors, close } = await openPortalTab(browser, { conversations:conversations() });
  try {
    const told = () => page.evaluate(() => Portal.assistantContext.told.get('chat')?.());
    assert.equal((await told()).communications_view, 'inbox');
    assert.equal((await told()).comms_view, 'inbox');
    await openRow(page, 'Pat');
    assert.equal((await told()).conversation_id, 'c1');
    assert.equal(await page.getByRole('button', { name:/\bAI\b|assistant/i }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('the assistant reads the inbox through published actions anyone who sees Communications has', () => {
  const actions = read('v1/platform/publication/action-adapters.ts'), bundles = read('v1/platform/publication/permission-bundles.ts');
  for (const id of ['comms.inbox.list', 'comms.inbox.search', 'comms.conversation.read']) {
    assert.match(actions, new RegExp(`id:"${id.replace(/\./g, '\\.')}"[^\\n]*effect:"read"`), id);
    assert.match(bundles, new RegExp(`view_comms: \\{ actions: \\[[^\\]]*"${id.replace(/\./g, '\\.')}"`), `${id} in view_comms`);
  }
});

test('phone: the header\'s search is hidden while Communications is open', async () => {
  const { page, close } = await openPortalTab(browser, { ...PHONE, conversations:conversations() });
  try { assert.deepEqual((await did(page, 'hide-search'))[0], ['chat']); } finally { await close(); }
});

test('phone: the inbox searches its conversations itself, and its views are one menu', async () => {
  const { page, server, errors, close } = await openPortalTab(browser, { ...PHONE, conversations:conversations() });
  try {
    await page.getByRole('button', { name:'Search', exact:true }).click();
    await page.getByRole('searchbox').fill('roof quote');
    await page.waitForFunction(() => document.querySelectorAll('.ck-rows .ck-row').length === 1);
    assert.deepEqual(await names(page), ['Ada Lane'], 'what is here is filtered at once');
    for (let tries = 0; tries < 40 && !server.requests(/GET search/).length; tries += 1) await page.waitForTimeout(50);
    assert.match(server.requests(/GET search/)[0].path, /q=roof(\+|%20)quote/, 'and older messages are asked for');
    await page.getByRole('button', { name:'Close search' }).click();
    await row(page, 'Pat').waitFor();
    await page.getByRole('region').getByRole('button', { name:'Inbox', exact:true }).click();
    await page.getByRole('menuitemradio', { name:'Closed' }).click();
    await page.waitForFunction(() => !document.querySelector('.ck-rows .ck-row'));
    assert.equal(await rows(page).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('an email that has only HTML shows its words', async () => {
  const { page, close } = await openKit(browser, { conversations:[conversation('e1', 'email', { name:'Ada Lane', address:'ada@example.com', subject:'Roof quote', messages:[inbound('', 60, { html:'<html><head><style>p{color:red}</style></head><body><p>The gutters <b>leak</b> again.</p></body></html>' })] })] });
  try {
    await openRow(page, 'Ada');
    const words = await pane(page).locator('.ck-mail-body').first().innerText();
    assert.match(words, /The gutters leak again\./);
    assert.doesNotMatch(words, /color:red/);
  } finally { await close(); }
});
