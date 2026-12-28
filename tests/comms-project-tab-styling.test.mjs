// How a project's Comms tab looks and what its reply box can carry: the organization's colour, never black, and a phone
// layout with a way back from an open conversation (FM-474); the shared rich editor for an email and what a text can
// carry (FM-587); no empty gutter for the unread dot (GP-10); and no AI of its own, while a message an assistant sent
// says so (GP-232). The tab is the shared inbox (GP-745), so this holds for Communications and the widgets as well.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { box, conversation, inbound, launch, openPage, openProjectTab, openRow, outbound, pane, row, said, send } from './helpers/comms-kit-page.mjs';

const ONE = { project_id:'project_1' };
const conversations = () => [
  conversation('c1', 'sms', { ...ONE, name:'Pat Customer', address:'+12065550100', unread_count:1, messages:[outbound('We are on our way', 40), inbound('Hello there', 30)] }),
  conversation('e1', 'email', { ...ONE, name:'Ada Lane with a rather long name for a phone', address:'ada@example.com', subject:'Roof quote', messages:[inbound('Thanks', 60)] })
];
const BRAND = 'rgb(10, 125, 79)';
const STYLE = ':root{--primary:rgb(10,125,79);--on-primary:#fff}';
let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());
/** Runs with the tab open, and closes it. Nothing may have thrown in the page. */
const tab = (options, run) => async () => {
  const opened = await openProjectTab(browser, { conversations:conversations(), style:STYLE, ...options });
  try { await run(opened); assert.deepEqual(opened.errors, []); } finally { await opened.close(); }
};
const PHONE = { viewport:{ width:360, height:780 }, touch:true };
const tools = (page) => pane(page).getByRole('button').evaluateAll((all) => all.map((button) => button.getAttribute('aria-label')).filter(Boolean));

test('what is filled is the organization\'s colour, never black', tab({}, async ({ page }) => {
  await openRow(page, 'Pat');
  await box(page).fill('Hi');
  await page.waitForTimeout(250);
  // The filled part of an element as [r, g, b], and every dark one on the tab.
  const [ours, sendFill, black] = await page.evaluate(([bubble, button]) => {
    const rgb = (value) => { const [r, g, b, a = 1] = value.match(/[\d.]+/g).map(Number); return (value.startsWith('color(') ? [r * 255, g * 255, b * 255] : [r, g, b]).concat(a); };
    const fill = (el) => [el, ...el.querySelectorAll('*')].map((node) => rgb(getComputedStyle(node).backgroundColor)).find(([, , , a]) => a > .5);
    return [fill(bubble), fill(button), [...document.querySelectorAll('#root *')].filter((el) => { const [r, g, b, a] = rgb(getComputedStyle(el).backgroundColor); return a > .5 && r + g + b < 160 && el.checkVisibility(); }).map((el) => el.className)];
  }, [await said(page).filter({ hasText:'We are on our way' }).elementHandle(), await send(page).elementHandle()]);
  assert.deepEqual(sendFill.slice(0, 3), [10, 125, 79], 'Send');
  assert.ok(ours[1] > ours[0] && ours[1] > ours[2], `what we said is a tint of it (${ours})`);
  assert.deepEqual(black, []);
}));

test('on a phone nothing is wider than the screen, and an open conversation goes back to the list', tab(PHONE, async ({ page }) => {
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#root :is(header,button,[role=group],.ck-composer)')].filter((el) => el.checkVisibility({ visibilityProperty:true }) && !el.closest('[inert]')).every((el) => { const { left, right } = el.getBoundingClientRect(); return left >= -1 && right <= innerWidth + 1; }));
  assert.equal(await fits(), true, 'the list');
  await openRow(page, 'Ada');
  await page.waitForTimeout(350);
  assert.equal(await fits(), true, 'a conversation');
  assert.equal(await page.locator('.ck-list').isVisible(), false);
  await pane(page).getByRole('button', { name:'Back' }).click();
  await row(page, 'Pat').waitFor({ state:'visible' });
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.ck-pane').isVisible(), false);
  assert.equal(await page.evaluate(() => Portal.CommsTab.context().conversation_id), undefined, 'and stays there');
}));

test('an email is written in the rich editor: formatting, files, emoji, dictation and audio, and no hint lines', tab({ files:['audio-notes/audio-notes.js'] }, async ({ page, server }) => {
  await openRow(page, 'Ada');
  const has = await tools(page);
  for (const name of ['Formatting', 'Attach files', 'Emoji', 'Dictate', 'Record audio', 'Send']) assert.ok(has.includes(name), `${name} in ${has}`);
  assert.equal(await box(page).evaluate((el) => el.isContentEditable), true);
  assert.equal(await pane(page).locator('textarea').filter({ visible:true }).count(), 0);
  assert.doesNotMatch(await pane(page).innerText(), /comma|Ctrl|Markdown/i);
  await pane(page).getByRole('button', { name:'Formatting' }).click();
  await box(page).click();
  await pane(page).getByRole('button', { name:/^Bold/ }).click();
  await page.keyboard.type('Tuesday');
  await send(page).click();
  await page.waitForFunction(() => document.querySelectorAll('.ck-mail').length === 2);
  const { body } = server.requests(/POST conversations\/e1\/reply/)[0];
  assert.equal(body.format, 'markdown');
  assert.match(body.text, /\*\*Tuesday\*\*/);
  assert.match(body.html, /<(strong|b)\b[^>]*>Tuesday/);
}));

const FILE = (name, type) => ({ name, mimeType:type, buffer:Buffer.from('x') });
const uploads = () => { window.PlatformAPI = { media:{ upload:async (_org, file, options) => { window.did.push(['upload', options.slot]); return { media:{ id:`m_${file.name}` } }; }, fileUrl:() => '' } }; };

test('an email\'s files go up as attachments and are sent by id', tab({ before:uploads }, async ({ page, server }) => {
  await openRow(page, 'Ada');
  await pane(page).locator('input[type=file]').setInputFiles([FILE('quote.pdf', 'application/pdf'), FILE('plan.pdf', 'application/pdf')]);
  await pane(page).locator('.ck-composer').getByText('plan.pdf').waitFor();
  await page.waitForFunction(() => window.did.filter(([kind]) => kind === 'upload').length === 2);
  await box(page).fill('Both attached');
  await send(page).click();
  await page.waitForFunction(() => document.querySelectorAll('.ck-mail').length === 2);
  assert.deepEqual(await page.evaluate(() => window.did.filter(([kind]) => kind === 'upload').map(([, slot]) => slot)), ['email_attachment', 'email_attachment']);
  assert.match(JSON.stringify(server.requests(/POST conversations\/e1\/reply/)[0].body.attachments), /m_quote\.pdf[^]*m_plan\.pdf/);
}));

test('a text carries plain words and one image or one audio note', tab({ before:uploads, files:['audio-notes/audio-notes.js'] }, async ({ page, server }) => {
  await openRow(page, 'Pat');
  const has = await tools(page);
  for (const name of ['Attach an image', 'Emoji', 'Dictate', 'Record audio', 'Send']) assert.ok(has.includes(name), `${name} in ${has}`);
  assert.equal(has.includes('Formatting'), false, 'a text has no formatting');
  const file = pane(page).locator('input[type=file]');
  await file.setInputFiles(FILE('roof.jpg', 'image/jpeg'));
  await page.waitForFunction(() => window.did.some(([kind]) => kind === 'upload'));
  await file.setInputFiles(FILE('second.jpg', 'image/jpeg'));
  await pane(page).getByText('A text can carry one image or one audio note.').waitFor();
  await box(page).fill('The roof');
  await send(page).click();
  await page.waitForFunction(() => document.querySelectorAll('.ck-msg').length === 3);
  const { body } = server.requests(/POST conversations\/c1\/reply/)[0];
  assert.equal(body.message, 'The roof');
  assert.equal(body.html, undefined);
  assert.match(JSON.stringify(body.image), /m_roof\.jpg/);
}));

test('a text flattens links and stray emphasis to plain text and keeps lists', async () => {
  const { page, close } = await openPage(browser);
  try {
    const plain = await page.evaluate(async (all) => { await Portal.CommunicationsUI.inbox(); return all.map((words) => window.CommsComposer.plainText(words)); }, [
      'Hi **Pat**, see [the quote](https://example.com/q%281%29) and https://x.test\n- Tear-off\n- New _shingles_\n1. One', '[https://a.test](https://a.test)', 'snake_case_name stays'
    ]);
    assert.deepEqual(plain, ['Hi Pat, see the quote (https://example.com/q(1)) and https://x.test\n- Tear-off\n- New shingles\n1. One', 'https://a.test', 'snake_case_name stays']);
  } finally { await close(); }
});

test('an unread row has no gutter of its own: names line up, and the dot is the organization\'s colour', tab({}, async ({ page }) => {
  const left = (name) => row(page, name).locator('strong').evaluate((el) => Math.round(el.getBoundingClientRect().left));
  assert.equal(await left('Pat'), await left('Ada'));
  assert.equal(await row(page, 'Pat').locator('.ck-unread').evaluate((el) => getComputedStyle(el).backgroundColor), BRAND);
  assert.equal(await row(page, 'Ada').locator('.ck-unread').count(), 0);
}));

test('the tab has no AI of its own, and a message an assistant sent says so', tab({
  conversations:[...conversations(), conversation('c2', 'sms', { ...ONE, name:'Bo Reed', address:'+12065550122', messages:[outbound('Your visit is at 9', 10, { source_kind:'ai' })] })]
}, async ({ page }) => {
  await openRow(page, 'Bo');
  assert.match(await pane(page).locator('.ck-meta').last().innerText(), /Assistant/);
  assert.equal(await page.getByRole('button', { name:/\bAI\b|assistant/i }).count(), 0);
}));
