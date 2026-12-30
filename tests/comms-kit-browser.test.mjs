// The one inbox of Communications (GP-745, docs/architecture/communications-app.md): the list, a conversation, the reply
// box and a new message, which the Communications tab, a project's Comms tab and the widgets all mount. Every click
// answers at once (GP-12), what is typed is never lost, a background read patches (GP-398, GP-401), the inbox takes the
// form of its own width, a channel that is off is nowhere, and the assistant's draft lands in the reply box (GP-748).
// The real files in Chromium against a small comms server (tests/helpers/comms-kit-page.mjs).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, box, conversation, did, inbound, launch, names, openKit, openPage, openRow, outbound, pane, poll, row, rows, said, send, stop, words } from './helpers/comms-kit-page.mjs';

let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

const PAT = { name:'Pat Customer', address:'+12065550100' };
const ADA = { name:'Ada Lane', address:'ada@example.com' };
const talk = () => [
  conversation('c1', 'sms', { ...PAT, messages:[inbound('Hello there', 30)] }),
  conversation('e1', 'email', { ...ADA, subject:'Roof quote', messages:[outbound('Here it is', 90, { subject:'Roof quote' }), inbound('Thanks, looks good', 60, { subject:'Re: Roof quote', sender:{ name:'Ada Lane', address:'ada@example.com' } })] })
];
/** Runs with an inbox open, and closes it. Nothing may have thrown in the page. */
const inbox = (options, run) => async () => {
  const opened = await openKit(browser, { conversations:talk(), ...(typeof options === 'function' ? options() : options) });
  try { await run(opened); assert.deepEqual(opened.errors, []); } finally { await opened.close(); }
};
const status = (page) => pane(page).getByRole('status').filter({ hasText:'Sending' });
const notSent = (page) => pane(page).getByRole('alert').filter({ hasText:'Not sent' });
const REPLY = /POST conversations\/c1\/reply/;

// Each test has a page of its own, so a few run at once.
describe('the Communications inbox', { concurrency:4 }, () => {

// ---- Sending ----------------------------------------------------------------------------------------------------------------

test('a reply is in the conversation and its row before the server answers, then settles where it is', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const held = server.hold(REPLY);
  await box(page).evaluate((editor) => { window.__editor = editor; });
  await box(page).fill('On my way');
  await send(page).click();
  await held.arrived;
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'On my way']);
  assert.equal(await status(page).count(), 1);
  assert.equal(await words(page), '', 'the box is empty for the next one');
  assert.match(await row(page, 'Pat').innerText(), /On my way/, 'its row says so too');
  held.release();
  await status(page).waitFor({ state:'detached' });
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'On my way'], 'one message, the stored one');
  assert.equal(await box(page).evaluate((editor) => window.__editor === editor), true, 'the box was never redrawn');
  assert.equal(server.requests(REPLY).length, 1);
  assert.equal(server.requests(REPLY)[0].body.message, 'On my way');
}));

test('the sent message does not come in a second time when it settles', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const held = server.hold(REPLY);
  await box(page).fill('On my way');
  await send(page).click();
  await held.arrived;
  await page.waitForFunction(() => !document.getAnimations().some((animation) => animation.effect?.target?.matches?.('.ck-msg')));
  await page.evaluate(() => { window.__entered = []; document.addEventListener('animationstart', (event) => { if (event.target.matches?.('.ck-msg')) window.__entered.push(event.target.innerText); }, true); });
  held.release();
  await status(page).waitFor({ state:'detached' });
  await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(() => window.__entered), []);
}));

test('a reply that fails keeps its words, Try again sends the same message once, Remove gives the words back', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  let held = server.hold(REPLY);
  await box(page).fill('Running late');
  await send(page).click();
  await held.arrived;
  held.fail('The carrier refused it');
  await notSent(page).waitFor();
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'Running late'], 'what was written is still there');
  held = server.hold(REPLY);
  await notSent(page).getByRole('button', { name:'Try again' }).click();
  await held.arrived;
  assert.equal(await status(page).count(), 1, 'trying again shows at once');
  held.release();
  await status(page).waitFor({ state:'detached' });
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'Running late']);
  const [first, second] = server.requests(REPLY).map((request) => request.body);
  assert.ok(first.idempotency_key);
  assert.equal(second.idempotency_key, first.idempotency_key, 'the server can tell it is the same message');

  held = server.hold(REPLY);
  await box(page).fill('Second thought');
  await send(page).click();
  await held.arrived;
  held.fail('No');
  await notSent(page).getByRole('button', { name:'Remove' }).click();
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'Running late']);
  assert.equal(await words(page), 'Second thought');
}));

test('a failed reply is still there after looking at another conversation', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const held = server.hold(REPLY);
  await box(page).fill('Running late');
  await send(page).click();
  await held.arrived;
  await openRow(page, 'Ada');
  held.fail('No');
  await openRow(page, 'Pat');
  await notSent(page).waitFor();
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there', 'Running late']);
}));

test('an email opens on the click under its own name, and the reply joins the thread as a sending card', inbox({}, async ({ page, server }) => {
  const reading = server.hold(/GET conversations\/e1$/);
  await row(page, 'Ada').click();
  await reading.arrived;
  assert.match(await pane(page).getByRole('button', { name:/Ada Lane/ }).innerText(), /Roof quote/, 'who and what, before its messages are here');
  assert.equal(await row(page, 'Ada').getAttribute('aria-current'), 'true');
  assert.equal(await send(page).isDisabled(), true, 'no reply before the thread is known');
  reading.release();
  await pane(page).locator('.ck-mail-body').getByText('Thanks, looks good').first().waitFor();

  const held = server.hold(/POST conversations\/e1\/reply/);
  await box(page).fill('Booked for Tuesday.');
  await send(page).click();
  await held.arrived;
  const cards = pane(page).getByRole('article');
  assert.equal(await cards.count(), 3);
  assert.match(await cards.last().innerText(), /Booked for Tuesday\.[^]*|Sending/);
  assert.equal(await status(page).count(), 1);
  // The answer to the send is enough: the card settles without waiting for the thread to be read again.
  const again = server.hold(/GET conversations\/e1$/);
  held.release();
  await status(page).waitFor({ state:'detached' });
  await again.arrived;
  assert.equal(await cards.count(), 3);
  assert.match(await cards.last().innerText(), /Booked for Tuesday\./);
  again.release();
  const { body } = server.requests(/POST conversations\/e1\/reply/)[0];
  assert.equal(body.format, 'markdown');
  assert.match(body.html, /Booked for Tuesday\./, 'an email has both parts');
}));

test('a new text is its own conversation at once, on a phone too, and becomes the real one', inbox({ viewport:{ width:433, height:820 }, touch:true }, async ({ page, server }) => {
  await page.evaluate(() => { window.kit.compose({ channel:'sms' }); });
  await pane(page).getByRole('textbox', { name:'To' }).fill('206 555 0199');
  await page.keyboard.press('Enter');
  const held = server.hold(/POST messages/);
  await box(page).fill('Your crew starts Monday');
  await send(page).click();
  await held.arrived;
  assert.equal(await pane(page).getByRole('textbox', { name:'To' }).count(), 0, 'the form is gone');
  assert.match(await pane(page).locator('header').innerText(), /2065550199/);
  assert.deepEqual(await said(page).allInnerTexts(), ['Your crew starts Monday']);
  assert.match(await rows(page).first().textContent(), /Your crew starts Monday/, 'the list behind it has it');
  await box(page).fill('One more thing');
  assert.equal(await send(page).isDisabled(), true, 'no second message until the conversation exists');
  held.release();
  await status(page).waitFor({ state:'detached' });
  await page.waitForFunction(() => /^new_/.test(window.kit.context().conversation_id || ''));
  assert.deepEqual(await said(page).allInnerTexts(), ['Your crew starts Monday']);
  assert.equal(await rows(page).count(), 3, 'one row for it');
  assert.equal(await words(page), 'One more thing', 'what was typed meanwhile is kept');
  await page.waitForFunction(() => !document.querySelector('.ck-layer:not([inert]) [data-send]').disabled);
  assert.deepEqual(server.requests(/POST messages/)[0].body.to, ['+12065550199']);
}));

test('somebody who never agreed to texts: They agreed records it once and the reply box is there', inbox({}, async ({ page, server }) => {
  const talk = server.conversations.find((item) => item.channel === 'sms'), number = talk.metadata.remote_address;
  talk.sms_status = { state:'no_consent' }; server.unagreed.add(number);
  await page.evaluate((id) => window.kit.open(id, 'sms'), talk.id);
  await pane(page).getByText('Has not agreed to texts').waitFor();
  assert.equal(await box(page).count(), 0);
  await pane(page).getByRole('button', { name:'They agreed' }).click();
  await box(page).waitFor();
  await page.waitForTimeout(300);
  const saved = server.sent.filter((entry) => /consents/.test(entry.path));
  assert.equal(saved.length, 1); assert.equal(saved[0].body.phone_number, number); assert.deepEqual(saved[0].body.purposes, ['customer_care']);
}));

test('somebody who texted STOP is put back only once everything is confirmed', inbox({}, async ({ page, server }) => {
  const talk = server.conversations.find((item) => item.channel === 'sms'), number = talk.metadata.remote_address;
  talk.sms_status = stop([number]); server.stopped.add(number);
  await page.evaluate(() => window.kit.refresh());
  await page.locator('.ck-row .ck-mark.danger').waitFor({ state:'attached' });
  await page.evaluate((id) => window.kit.open(id, 'sms'), talk.id);
  await pane(page).getByRole('button', { name:'Resubscribe' }).click();
  const dialog = page.getByRole('dialog', { name:'Resubscribe to texts' }), go = dialog.getByRole('button', { name:'Resubscribe' });
  await dialog.getByText('Acme Roofing is responsible for this.').waitFor();
  assert.equal(await dialog.getByRole('note').count(), 1, 'the carrier blocks them too, and it says so');
  assert.equal(await go.isDisabled(), true);
  for (const box of await dialog.getByRole('checkbox').all()) await box.check();
  assert.equal(await go.isDisabled(), true, 'how they said it is asked too');
  await dialog.getByRole('radio', { name:'By phone' }).check();
  assert.equal(await go.isDisabled(), false);
  await dialog.getByRole('checkbox').first().uncheck();
  assert.equal(await go.isDisabled(), true);
  await dialog.getByRole('checkbox').first().check();
  assert.equal(await page.locator('.ck-row .ck-mark.danger').count(), 1);
  await go.click();
  await dialog.waitFor({ state:'detached' });
  await box(page).waitFor();
  assert.equal(await page.locator('.ck-row .ck-mark.danger').count(), 0, 'its row is not marked any more');
  const sent = server.requests(/POST sms\/resubscribe/);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].body.phone_numbers, sent[0].body.method, sent[0].body.confirmed], [[number], 'phone', ['permission', 'service_only', 'responsible']]);
}));

test('closing the confirmation changes nothing, and where STOP is final there is no button', inbox({}, async ({ page, server }) => {
  const talk = server.conversations.find((item) => item.channel === 'sms'), number = talk.metadata.remote_address;
  talk.sms_status = stop([number]);
  await page.evaluate((id) => window.kit.open(id, 'sms'), talk.id);
  await pane(page).getByRole('button', { name:'Resubscribe' }).click();
  await page.getByRole('dialog').getByRole('checkbox').first().waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state:'detached' });
  assert.equal(await pane(page).getByRole('button', { name:'Resubscribe' }).count(), 1);
  assert.equal(server.requests(/POST sms\/resubscribe/).length, 0);
  const other = conversation('c9', 'sms', { name:'Final Stop', address:'+12065550109', messages:[inbound('STOP', 5)] });
  other.sms_status = stop(['+12065550109'], { can_resubscribe:false }); server.conversations.push(other);
  await page.evaluate(() => window.kit.open('c9', 'sms'));
  await pane(page).getByText(/^Replied STOP/).waitFor();
  assert.equal(await pane(page).locator('.ck-layer:not([inert])').last().getByRole('button', { name:'Resubscribe' }).count(), 0);
}));

test('a new text to somebody who texted STOP cannot go before they are put back', inbox({}, async ({ page, server }) => {
  server.stopped.add('2065550178').add('+12065550178');
  await page.evaluate(() => { window.kit.compose({ channel:'sms' }); });
  await pane(page).getByRole('textbox', { name:'To' }).fill('2065550178');
  await page.keyboard.press('Enter');
  await box(page).fill('Hello');
  await pane(page).getByRole('button', { name:'Resubscribe' }).waitFor();
  assert.equal(await send(page).isDisabled(), true);
}));

test('a new text to somebody who never agreed waits for They agreed', inbox({}, async ({ page, server }) => {
  server.unagreed.add('2065550177').add('+12065550177');
  await page.evaluate(() => { window.kit.compose({ channel:'sms' }); });
  await pane(page).getByRole('textbox', { name:'To' }).fill('2065550177');
  await page.keyboard.press('Enter');
  await box(page).fill('Hello');
  const agreed = pane(page).getByRole('button', { name:'They agreed' });
  await agreed.waitFor();
  assert.equal(await send(page).isDisabled(), true);
  await agreed.click();
  await page.waitForFunction(() => !document.querySelector('.ck-new .ck-send').disabled);
}));

test('a new email that fails can be taken back into the form as it was', inbox({}, async ({ page, server }) => {
  await page.evaluate(() => { window.kit.compose({ channel:'email', to:['bo@example.com'], subject:'Your visit', text:'See you Friday' }); });
  const held = server.hold(/POST messages/);
  await send(page).click();
  await held.arrived;
  held.fail('Mail is down');
  await notSent(page).getByRole('button', { name:'Remove' }).click();
  await pane(page).getByRole('textbox', { name:'Subject' }).waitFor();
  assert.equal(await pane(page).getByRole('textbox', { name:'Subject' }).inputValue(), 'Your visit');
  assert.match(await pane(page).innerText(), /bo@example\.com/);
  assert.equal(await words(page), 'See you Friday');
}));

test('Resolve takes the conversation out of the inbox at once, and puts it back when the server refuses', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const held = server.hold(/POST conversation-workflow/);
  await pane(page).getByRole('button', { name:'Resolve' }).click();
  await held.arrived;
  await page.waitForFunction(() => document.querySelectorAll('.ck-rows .ck-row').length === 1);
  assert.deepEqual(await names(page), ['Ada Lane']);
  held.fail('Not allowed', 403);
  await row(page, 'Pat').waitFor();
  assert.equal(await box(page).count(), 1, 'it can be answered again');
  assert.match(JSON.stringify(await did(page, 'toast')), /Not allowed/);
}));

test('a call opens its pane on the click, before its details are here', inbox(() => ({
  calls:[{ id:'call_1', channel:'call', status:'open', contact_name:'Cal Lee', contact_address:'+12065550177', participants:[], last_message:{ text:'Missed call' }, last_message_at:ago(5), missed:true }],
  before:() => { window.Portal.CommunicationsWorkspace = { mountCall:(root, options) => { window.mounted = options.callId; root.textContent = 'The call'; return { destroy(){}, refresh(){} }; } }; }
}), async ({ page }) => {
  await row(page, 'Cal Lee').click();
  assert.match(await pane(page).locator('header').innerText(), /Cal Lee/);
  await pane(page).getByText('The call').waitFor();
  assert.equal(await page.evaluate(() => window.mounted), 'call_1');
}));

// ---- What was typed ---------------------------------------------------------------------------------------------------------

test('what is typed belongs to its conversation: leaving, a new message and coming back lose nothing', inbox({}, async ({ page }) => {
  await openRow(page, 'Pat');
  await box(page).fill('Half a text');
  await openRow(page, 'Ada');
  assert.equal(await words(page), '');
  await box(page).fill('Half an email');
  await page.evaluate(() => { window.kit.compose({ channel:'email' }); });
  await pane(page).getByRole('textbox', { name:'Subject' }).fill('Half a subject');
  await box(page).fill('Half a new one');
  await openRow(page, 'Pat');
  assert.equal(await words(page), 'Half a text');
  await openRow(page, 'Ada');
  assert.equal(await words(page), 'Half an email');
  await page.evaluate(() => { window.kit.compose({ channel:'email' }); });
  assert.equal(await pane(page).getByRole('textbox', { name:'Subject' }).inputValue(), 'Half a subject');
  assert.equal(await words(page), 'Half a new one');
}));

// ---- Background reads -------------------------------------------------------------------------------------------------------

const many = () => Array.from({ length:30 }, (_, index) => conversation(`m${index}`, 'sms', { name:`Person ${String(index).padStart(2, '0')}`, address:`+1206555${1000 + index}`, messages:[inbound(`Message ${index}`, 10 + index)] }));

test('opened on a view, a late answer to the read before the views were known is not taken as that view\'s list (GP-770)', async () => {
  const { page, server, errors, close } = await openPage(browser, { conversations:[...talk(), conversation('s1', 'sms', { name:'Sent Only', address:'+12065550111', messages:[outbound('Your invoice', 20)] })] });
  try {
    let views; const known = new Promise((resolve) => { views = resolve; });
    await page.route('**/config-library/read/comms_view', async (route) => { await known; await route.fallback(); });
    const every = server.hold(/^GET inbox\?(?!.*needs_reply)/);
    await page.evaluate(async () => {
      const host = document.createElement('div'); host.style.cssText = 'height:700px;display:grid'; document.body.append(host);
      window.kit = (await Portal.CommunicationsUI.inbox()).mount(host, { view:'needs_reply' }); window.kit.refresh();
    });
    await every.arrived;
    views();
    await rows(page).filter({ hasText:'Pat' }).waitFor();
    every.release();
    await page.waitForTimeout(400);
    assert.equal(await rows(page).filter({ hasText:'Sent Only' }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a background read that finds nothing new touches nothing', inbox({}, async ({ page }) => {
  await openRow(page, 'Pat');
  await poll(page);
  await page.waitForTimeout(700);
  await page.evaluate(() => { window.__changes = []; new MutationObserver((records) => window.__changes.push(...records.map((record) => `${record.type} ${record.target.className || record.target.nodeName}`))).observe(document.querySelector('.ck'), { subtree:true, childList:true, attributes:true, characterData:true }); });
  await poll(page);
  await poll(page);
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(() => window.__changes), []);
}));

test('a background read changes only what changed: rows, scroll, focus, an open menu and the reply box stay', inbox(() => ({ conversations:many() }), async ({ page, server }) => {
  await openRow(page, 'Person 00');
  await box(page).fill('Still typing');
  const list = page.locator('.ck-rows');
  await list.evaluate((el) => { el.scrollTop = 600; window.__rows = new Map([...el.children].map((node) => [node.dataset.key, node])); });
  await row(page, 'Person 14').focus();
  server.conversations.find((entry) => entry.id === 'm16').messages.push(inbound('Something new', 29.5));
  server.conversations.find((entry) => entry.id === 'm0').messages.push(inbound('Are you there?', 1));
  await poll(page);
  await said(page).getByText('Are you there?').waitFor();
  // Its place in the list may change with its time; it is the same row, with its new words.
  assert.match(await row(page, 'Person 16').innerText(), /Something new/);
  assert.equal(await list.evaluate((el) => [...el.children].every((node) => window.__rows.get(node.dataset.key) === node)), true, 'every row is the row that was there');
  assert.equal(await list.evaluate((el) => el.scrollTop), 600);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Person 14/);
  assert.equal(await words(page), 'Still typing');

  const views = page.getByRole('button', { name:'Inbox' });
  await views.click();
  await page.getByRole('menu', { name:'Views' }).waitFor();
  server.conversations.unshift(conversation('fresh', 'sms', { name:'Newcomer', address:'+12065559999', messages:[inbound('First text', 0)] }));
  await poll(page);
  await row(page, 'Newcomer').waitFor();
  assert.equal(await page.getByRole('menu', { name:'Views' }).isVisible(), true, 'the menu someone opened is still open');
  assert.equal(await views.getAttribute('aria-expanded'), 'true');
  assert.equal(await list.evaluate((el) => [...el.children].filter((node) => window.__rows.get(node.dataset.key) !== node).length), 1, 'one row joined; the others were left alone');
}));

test('a background read leaves a menu of the open conversation open', inbox({}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  await pane(page).locator('header').getByRole('button', { name:/More/ }).click();
  const snooze = page.getByRole('menuitem', { name:'Snooze' });
  await snooze.waitFor();
  server.conversations.find((entry) => entry.id === 'c1').messages.push(inbound('Are you there?', 1));
  await poll(page);
  await said(page).getByText('Are you there?').waitFor();
  await page.waitForTimeout(200);
  assert.equal(await snooze.isVisible(), true);
}));

test('a background read leaves a voice note that is playing alone', inbox({
  files:['audio-notes/audio-notes.js'],
  conversations:[conversation('c1', 'sms', { ...PAT, messages:[inbound('', 30, { metadata:{ audio_note:{ public_url:'https://fm.test/note.mp3', duration_seconds:12, peaks:[.2, .6, .4] } } })] })]
}, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const play = pane(page).getByRole('button', { name:'Play audio note' });
  await play.waitFor();
  await page.evaluate(() => { window.__audio = document.querySelector('.ck-messages audio'); window.__audio.closest('.fm-an-player').querySelector('.fm-an-time').textContent = '0:05 / 0:12'; });
  server.conversations[0].messages.push(inbound('Did you hear it?', 0));
  await poll(page);
  await said(page).getByText('Did you hear it?').waitFor();
  assert.equal(await page.evaluate(() => window.__audio.isConnected && document.querySelectorAll('.ck-messages audio').length === 1), true, 'the same player');
  assert.match(await said(page).first().innerText(), /0:05/, 'where it was');
}));

test('a message someone scrolled up to read stays where it is when a new one comes', inbox(() => ({
  conversations:[conversation('c1', 'sms', { ...PAT, messages:Array.from({ length:40 }, (_, index) => inbound(`Line ${index}`, 400 - index * 6)) })]
}), async ({ page, server }) => {
  await openRow(page, 'Pat');
  const messages = pane(page).locator('.ck-messages');
  await messages.evaluate((el) => { el.scrollTop = 200; });
  server.conversations[0].messages.push(inbound('The newest', 0));
  await poll(page);
  await said(page).getByText('The newest').waitFor({ state:'attached' });
  await page.waitForTimeout(350);
  assert.equal(await messages.evaluate((el) => el.scrollTop), 200);
}));

// ---- Its own width ----------------------------------------------------------------------------------------------------------

test('the inbox takes the form of its own width, not the window\'s, and follows it', inbox({ width:1100, off:[] }, async ({ page }) => {
  const list = page.locator('.ck-list'), detail = page.locator('.ck-pane'), size = () => page.locator('.ck').getAttribute('data-size');
  const resize = async (width, expected) => { await page.locator('#root').evaluate((el, width) => { el.style.width = `${width}px`; }, width); await page.waitForFunction((expected) => document.querySelector('.ck').dataset.size === expected, expected); await page.waitForTimeout(330); };
  assert.equal(await size(), 'large');
  await openRow(page, 'Pat');
  assert.equal(await list.isVisible() && await detail.isVisible(), true, 'both beside each other');
  await box(page).fill('Kept');

  await resize(700, 'medium');
  assert.equal(await list.isVisible() && await detail.isVisible(), true);
  // The list is too narrow for a row of channel buttons: its view menu has them.
  assert.equal(await page.getByRole('group', { name:'Channels' }).isVisible(), false);
  await page.getByRole('button', { name:'Inbox' }).click();
  await page.getByRole('menuitemradio', { name:'Texts' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.ck-rows .ck-row').length === 1);
  await page.getByRole('menu', { name:'Views' }).waitFor({ state:'detached' });
  await page.getByRole('button', { name:'Texts' }).click();
  await page.getByRole('menuitemradio', { name:'Texts' }).click();
  await row(page, 'Ada').waitFor();

  await resize(619, 'small');
  assert.equal(await list.isVisible(), false, 'one at a time: the conversation');
  assert.equal(await words(page), 'Kept', 'the same reply box');
  await pane(page).getByRole('button', { name:'Back' }).click();
  await page.waitForTimeout(350);
  assert.equal(await list.isVisible(), true);
  assert.equal(await detail.isVisible(), false, 'and Back is the list');

  await resize(620, 'medium');
  assert.equal(await detail.isVisible(), true);
  await resize(900, 'large');
  assert.equal(await page.getByRole('group', { name:'Channels' }).isVisible(), true);
  for (const width of [320, 700, 1100]) { await resize(width, width < 620 ? 'small' : width < 900 ? 'medium' : 'large'); assert.equal(await page.locator('.ck').evaluate((el) => [...el.querySelectorAll('.ck-bar,.ck-rows')].every((part) => part.scrollWidth <= part.clientWidth + 1)), true, `nothing is cut off at ${width}`); }
}));

test('nothing moves for someone who asked for less movement', inbox({ reducedMotion:'reduce' }, async ({ page, server }) => {
  // Whatever starts moving, however briefly, and is not over at once.
  await page.evaluate(() => {
    window.__moved = [];
    for (const name of ['transitionrun', 'animationstart']) document.addEventListener(name, (event) => {
      const slow = event.target.getAnimations({ subtree:true }).filter((animation) => { const { duration, iterations } = animation.effect.getComputedTiming(); return iterations !== Infinity && duration > 1; });
      slow.forEach((animation) => { const what = `${event.target.className}${animation.effect.pseudoElement || ''} ${animation.transitionProperty || animation.animationName}`; if (!window.__moved.includes(what)) window.__moved.push(what); });
    }, true);
  });
  const moved = async () => { await page.waitForTimeout(100); return page.evaluate(() => window.__moved); };
  await openRow(page, 'Pat');
  assert.deepEqual(await moved(), []);
  server.conversations.push(conversation('n', 'sms', { name:'Newcomer', address:'+12065559999', messages:[inbound('First text', 0)] }));
  await poll(page);
  assert.deepEqual(await moved(), []);
  await page.getByRole('button', { name:'Inbox' }).click();
  assert.deepEqual(await moved(), []);
}));

// ---- Channels ---------------------------------------------------------------------------------------------------------------

test('a channel that is off has no button, no rows and no view', async () => {
  const conversations = [...talk(), conversation('w1', 'webchat', { name:'Wes Web', messages:[inbound('Hi from the website', 5)] })];
  const buttons = (page) => page.getByRole('group', { name:'Channels' }).getByRole('button').evaluateAll((list) => list.map((button) => button.getAttribute('aria-label')));
  const views = async (page) => { await page.getByRole('button', { name:'Inbox' }).click(); const found = await page.getByRole('menuitemradio').allInnerTexts(); await page.keyboard.press('Escape'); return found.map((name) => name.trim()); };
  for (const { off, shown, channels } of [
    { off:['apps.live_chat'], channels:['Email', 'Texts', 'Chats', 'Calls'], shown:['Wes Web', 'Pat Customer', 'Ada Lane'] },
    { off:['apps.live_chat', 'comms.sms'], channels:['Email', 'Chats', 'Calls'], shown:['Wes Web', 'Ada Lane'] },
    { off:['apps.live_chat', 'comms.sms', 'comms.portal_chat'], channels:['Email', 'Calls'], shown:['Ada Lane'] },
    { off:['apps.live_chat', 'comms.email', 'comms.portal_chat'], channels:['Texts', 'Calls'], shown:['Pat Customer'] }
  ]) {
    // The server answers with everything on purpose: the inbox leaves out what this person does not have.
    const { page, errors, close } = await openKit(browser, { conversations:structuredClone(conversations), off });
    try {
      assert.deepEqual(await buttons(page), channels, off.join());
      assert.deepEqual(await names(page), shown, off.join());
      assert.ok((await views(page)).includes('Calls'));
      assert.deepEqual(errors, []);
    } finally { await close(); }
  }
  // Website chat alone: no company hub, so no calls, no snoozing, nothing waiting to go out.
  const { page, close } = await openKit(browser, { conversations:[], off:['apps.comms'], chat:() => ({ ok:true, features:{}, conversations:[{ id:'w1', status:'open', visitor:{ name:'Wes Web' }, last_message:{ text:'Hi', direction:'inbound' }, last_message_at:ago(1) }] }) });
  try {
    assert.deepEqual(await names(page), ['Wes Web']);
    assert.equal(await page.getByRole('group', { name:'Channels' }).getByRole('button').count(), 0);
    assert.deepEqual((await views(page)).filter((name) => ['Calls', 'Snoozed', 'Upcoming'].includes(name)), []);
  } finally { await close(); }
});

// ---- What the reviews found (GP-745) -------------------------------------------------------------------------------------------

test('a conversation opened by its address gets its own channel\'s reply box', inbox({ mount:{ conversation:'e1' } }, async ({ page }) => {
  await pane(page).locator('.ck-mail-body').getByText('Thanks, looks good').first().waitFor();
  assert.equal(await pane(page).locator('.ck-composer').getAttribute('data-channel'), 'email');
  assert.equal(await pane(page).getByRole('button', { name:'Formatting' }).count(), 1);
}));

test('a website chat has Team note the first time it is opened', inbox({ off:[], conversations:[], chat:(_method, path) => path.includes('conversations/w1')
  ? { ok:true, conversation:{ id:'w1', status:'open', visitor:{ name:'Wes Web' } }, messages:[{ id:'m1', direction:'inbound', sender:{ type:'visitor' }, text:'Hi', created_at:ago(1) }] }
  : { ok:true, features:{}, conversations:[{ id:'w1', status:'open', visitor:{ name:'Wes Web' }, last_message:{ text:'Hi', direction:'inbound' }, last_message_at:ago(1) }] } }, async ({ page }) => {
  await openRow(page, 'Wes');
  await pane(page).getByRole('button', { name:'Team note' }).waitFor();
}));

test('Escape leaves the reply box with its words, and the window it is in hears only the next one', inbox({}, async ({ page }) => {
  await page.evaluate(() => { window.__escapes = 0; document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.__escapes += 1; }, true); });
  await openRow(page, 'Pat');
  await box(page).fill('Half a reply');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__escapes), 0);
  assert.equal(await words(page), 'Half a reply');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__escapes), 1);
}));

test('a menu opens above the window the inbox is in', inbox({ before:() => {
  window.Portal.modals = { top:() => ({ el:document.getElementById('root') }) };
}, style:'#root{position:fixed;inset:0;z-index:2147483200}' }, async ({ page }) => {
  await page.getByRole('button', { name:'Inbox' }).click();
  const seen = await page.getByRole('menuitemradio').first().evaluate((item) => { const at = item.getBoundingClientRect(); return item.contains(document.elementFromPoint(at.left + 12, at.top + 12)); });
  assert.equal(seen, true);
}));

test('Back closes a new message, and its address opens it again', inbox({}, async ({ page }) => {
  await page.evaluate(() => { window.kit.compose({ channel:'email' }); });
  await pane(page).getByRole('textbox', { name:'Subject' }).fill('Kitchen');
  await page.evaluate(() => window.kit.route({ view:'', channel:'', conversation:'' }));
  await page.locator('.ck-new:not(.is-leaving)').waitFor({ state:'detached' });
  await page.evaluate(() => window.kit.route({ view:'', channel:'', conversation:'new' }));
  assert.equal(await pane(page).getByRole('textbox', { name:'Subject' }).inputValue(), 'Kitchen');
}));

test('what was typed is there after the page is loaded again', inbox({}, async ({ page }) => {
  await openRow(page, 'Pat');
  await box(page).fill('Half a reply');
  await page.waitForFunction(() => Object.keys(sessionStorage).some((key) => key.startsWith('fm-comms-draft:')));
  await page.reload();
  await page.evaluate(async () => { await window.AppSlots.load(); window.kit = (await Portal.CommunicationsUI.inbox()).mount(document.getElementById('root'), {}); });
  await openRow(page, 'Pat');
  assert.equal(await words(page), 'Half a reply');
}));

test('someone who may only read has no reply box and nothing to press that the server refuses', inbox({ before:() => {
  window.Portal.util.mayUse = (permission) => permission === 'view_live_chat';
} }, async ({ page }) => {
  await openRow(page, 'Pat');
  assert.deepEqual(await said(page).allInnerTexts(), ['Hello there']);
  assert.equal(await box(page).count(), 0);
  assert.equal(await pane(page).getByRole('button', { name:/^(Resolve|Call|Reopen)$/ }).count(), 0);
  assert.equal(await page.evaluate(() => window.CommsKit.sendable().length), 0);
}));

// ---- The assistant's draft --------------------------------------------------------------------------------------------------

const offer = (page, detail) => page.evaluate((detail) => !window.dispatchEvent(new CustomEvent('fm:comms:draft', { cancelable:true, detail })), detail);

test('the assistant\'s draft is taken and put in the reply box it was asked for, unsent', inbox({}, async ({ page, server }) => {
  assert.equal(await offer(page, { conversation_id:'c1', channel:'sms', text:'We can come Tuesday.' }), true, 'the event was taken');
  assert.match(await pane(page).locator('header').innerText(), /Pat Customer/, 'its conversation was opened');
  await page.waitForFunction(() => document.querySelector('.ck-layer:not([inert]) [data-composer-input]')?.textContent.includes('We can come Tuesday.'));
  assert.equal(await offer(page, { conversation_id:'c1', channel:'sms', text:'Or Wednesday.' }), true);
  assert.equal(await words(page), 'Or Wednesday.', 'another draft for the open conversation replaces it');

  assert.equal(await offer(page, { channel:'email', to:'bo@example.com', subject:'Your visit', text:'See you Friday' }), true);
  assert.equal(await pane(page).getByRole('textbox', { name:'Subject' }).inputValue(), 'Your visit');
  assert.match(await pane(page).innerText(), /bo@example\.com/);
  assert.equal(await words(page), 'See you Friday');
  assert.equal(server.requests(/POST (messages|.*reply)/).length, 0, 'nothing was sent');
}));

test('a draft for another project, or with no inbox on screen, is not taken', async () => {
  const { page, close } = await openKit(browser, { conversations:talk(), mount:{ surface:'project', projectId:'project_1' } });
  try {
    assert.equal(await offer(page, { project_id:'project_2', channel:'email', to:'bo@example.com', text:'Hi' }), false);
    assert.equal(await offer(page, { project_id:'project_1', channel:'email', to:'bo@example.com', text:'Hi' }), true);
    assert.equal(await words(page), 'Hi');
    await page.evaluate(() => { window.kit.destroy(); });
    assert.equal(await offer(page, { project_id:'project_1', channel:'email', to:'bo@example.com', text:'Hi' }), false);
  } finally { await close(); }
});

// ---- The widgets ------------------------------------------------------------------------------------------------------------

test('the inbox, one conversation and a new message mount as widgets, each its own size', async () => {
  const { page, server, errors, close } = await openPage(browser, { conversations:talk().map((entry) => ({ ...entry, project_id:entry.id === 'c1' ? 'project_1' : '' })), viewport:{ width:1300, height:800 }, files:['platform-widgets/runtime.js'] });
  try {
    await page.evaluate(async () => {
      const root = document.getElementById('root');
      root.style.cssText = 'display:grid;grid-template-columns:320px 400px 500px;gap:10px;height:700px';
      window.widgets = {};
      for (const [name, id, config] of [['inbox', 'comms.inbox', { project_id:'project_1' }], ['conversation', 'comms.conversation', { conversation_id:'e1', channel:'email' }], ['compose', 'comms.compose', { channel:'sms', to:'+12065550143', text:'We can come Tuesday.' }]]) {
        const place = document.createElement('div');
        place.dataset.name = name; place.style.cssText = 'min-width:0;height:700px';
        root.append(place);
        window.widgets[name] = window.FirstMateWidgets.mount(place, { id, version:'1', config, target:{ scope:'organization', organizationId:'org_1' } }, { surface:'dashboard' });
      }
      await Promise.all(Object.values(window.widgets).map((widget) => widget.ready));
    });
    const widget = (name) => page.locator(`[data-name=${name}]`);
    await widget('inbox').getByRole('button', { name:/Pat Customer/ }).waitFor();
    assert.deepEqual(await widget('inbox').locator('.ck-row strong').allTextContents(), ['Pat Customer'], 'the project\'s conversations only');
    await widget('conversation').locator('.ck-mail-body').getByText('Thanks, looks good').first().waitFor();
    assert.equal(await widget('conversation').locator('.ck-row').first().isVisible().catch(() => false), false, 'one conversation, no list');
    assert.equal(await widget('conversation').getByRole('button', { name:'Back' }).count(), 0, 'and nothing to go back to');
    assert.match(await widget('compose').innerText(), /206[^]*5550143|2065550143/);
    assert.match(await widget('compose').innerText(), /We can come Tuesday\./);
    assert.equal(server.requests(/POST messages/).length, 0, 'filled in, not sent');
    await widget('compose').getByRole('button', { name:'Send', exact:true }).click();
    await widget('compose').locator('.ck-msg').getByText('We can come Tuesday.').waitFor();
    assert.equal(server.requests(/POST messages/).length, 1);
    await page.evaluate(() => { Object.values(window.widgets).forEach((widget) => widget.destroy()); });
    assert.equal(await page.locator('.ck').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

});
