// The five places that write a text or an email with the one message editor (docs/architecture/message-editor.md, GP-757):
// message templates, feedback requests, appointment confirmations, a blast and a scheduled message. In each: a message
// nobody touched is saved back byte for byte, and typing changes only what was typed. Every writer is stubbed; nothing
// is sent. node --test tests/message-editor-places-browser.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const LIBRARIES = new URL('../../libraries/', import.meta.url);
const company = await readFile(new URL('apps/settings/company.js', LIBRARIES), 'utf8');
const CONFIRMATIONS = company.slice(company.indexOf('    const ssHelp = '), company.indexOf('    /* Permission sets, for the confirmation-visibility role picker. */'));
// Windows line breaks, spaces at both ends, a value nothing fills in, spaces in a value, broken markup, a tab, an emoji.
const BODY = 'Hi {{ first_name }},\r\n\r\nThanks  for [this](https://x.example/a) and {{nobody}} {{\r\n**[Go]({{company_name}})**\r\n\tlast 🌩️ line \r\n ';
const SUBJECT = ' About {{company_name}}  now ';
const PAGE = `<!doctype html><meta charset="utf-8"><main id="host"></main><script>
window.FirstMateCrmOverview={registerWidget:(id,widget)=>{window.__schedule=widget;}};
window.__APP={userOrgId:'org',orgId:'org',userId:'u',theme:{name:'Ridge',primary:'#0b6b4f'}};window.saved=[];window.Portal={};
window.PlatformAPI={request:async(path,options={})=>window.answer(String(path),options)};</script>
${['editor-frame/editor-frame', 'message-editor/message-format', 'message-editor/message-editor', 'communications-templates/communications-templates', 'apps/comms/settings', 'apps/comms/settings-messages', 'apps/settings/feedback', 'blast/blast', 'apps/crm/overview-schedule'].map((file) => `<script src="/libraries/${file}.js"></script>`).join('')}`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());
async function place(run) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } }), errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/libraries/') && url.pathname.endsWith('.js')) return route.fulfill({ contentType: 'application/javascript', body: await readFile(new URL(url.pathname.slice(11), LIBRARIES)) });
    return url.pathname === '/' ? route.fulfill({ contentType: 'text/html', body: PAGE }) : route.fulfill({ status: 204, body: '' });
  });
  await page.goto('http://places.test/');
  await run(page);
  assert.deepEqual(errors, []);
  await page.close();
}
const last = async (page, count) => { await page.waitForFunction((n) => window.saved.length >= n, count); return page.evaluate(() => window.saved.at(-1)); };
const write = async (page, field, words, at = '') => { await page.locator(`${at} .fmme [data-field=${field}]`).click(); await page.keyboard.press('Control+End'); await page.keyboard.type(words); };
const shown = (page) => page.locator('.fmme [data-field=body]').waitFor();

for (const channel of ['sms', 'email']) test(`a message template (${channel})`, () => place(async (page) => {
  await page.evaluate(async ([channel, subject, body]) => {
    window.CommsAPI = { templates: { list: async () => ({ templates: [{ id: 't1', name: 'One', channel, category: '', subject: channel === 'email' ? subject : '', body, active: true }] }), update: async (org, id, payload) => { window.saved.push(payload); return { template: { id, ...payload } }; } } };
    window.Portal.can = () => true;
    window.FirstMateCommsSettings.mount(document.querySelector('#host'), { orgId: 'org', section: 'templates', page: 't1' });
  }, [channel, SUBJECT, BODY]);
  await shown(page);
  // Everything saves itself; a message nobody touched goes back byte for byte.
  const name = page.locator('[data-path=name]');
  await name.fill('Two'); await name.press('Tab');
  const until = async (check) => { await page.waitForFunction(([key, value]) => window.saved.at(-1)?.[key] === value, check); return page.evaluate(() => window.saved.at(-1)); };
  let sent = await until(['name', 'Two']);
  assert.equal(sent.body, BODY); assert.equal(sent.subject, channel === 'email' ? SUBJECT : '');
  await write(page, 'body', 'x'); sent = await until(['body', `${BODY}x`]);
  assert.equal(sent.subject, channel === 'email' ? SUBJECT : '');
  // The save did not take the person out of the message.
  await page.keyboard.type('y');
  await until(['body', `${BODY}xy`]);
}));

test('a feedback request: text, email and portal card', () => place(async (page) => {
  const messages = { sms_text: BODY, email_subject: SUBJECT, email_body: `${BODY}e`, portal_title: ' Hello {{customer_first_name}} ', portal_body: 'One\r\nTwo ', portal_cta: ' Rate us ' };
  await page.evaluate((messages) => {
    const settings = { survey: { scale: 5, question: 'How?' }, review: { mode: 'never', destinations: [] }, channels: { sms: true, email: true, portal: true }, messages, delivery: { trigger: 'manual' } };
    window.answer = (path, options) => { if (options.method === 'PUT') window.saved.push(options.body); return path.endsWith('/requests') ? { totals: {}, requests: [] } : { settings: options.body || settings, revision: 1, available_channels: { sms: true, email: true, portal: true } }; };
    window.FirstMateFeedbackSettings.mount(document.querySelector('#host'), { orgId: 'org', initialView: 'delivery', surface: 'settings' });
  }, messages);
  await shown(page);
  const tab = (id) => page.click(`[data-fb-message-tab=${id}]`), save = () => page.click('[data-fb-save]');
  for (const id of ['email', 'portal', 'sms']) { await tab(id); await shown(page); }
  await write(page, 'body', 'x'); await save();
  assert.deepEqual((await last(page, 1)).messages, { ...messages, sms_text: `${BODY}x` });
  await tab('email'); await write(page, 'subject', 'y'); await save();
  assert.deepEqual((await last(page, 2)).messages, { ...messages, sms_text: `${BODY}x`, email_subject: `${SUBJECT}y` });
  await tab('portal'); await write(page, 'button', 'z'); await save();
  assert.deepEqual((await last(page, 3)).messages, { ...messages, sms_text: `${BODY}x`, email_subject: `${SUBJECT}y`, portal_cta: ' Rate us z' });
}));

test('the appointment confirmation: text and email in one editor', () => place(async (page) => {
  const messages = { sms_text: BODY, on_my_way_text: 'We are on our way and will be with you soon, {{customer.name}}. ', email_subject: SUBJECT, email_body: `${BODY}e` };
  await page.evaluate(async ([source, messages]) => {
    document.querySelector('#host').innerHTML = '<div id="csApptConfirmSection"></div>';
    window.PlatformAPI.appointments = { settings: async () => ({ settings: { messages } }), saveSettings: async (org, branch, payload) => { window.saved.push(payload); return { settings: payload }; } };
    const escapeHtml = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
    await new Function('escapeHtml', 'accessRoleOptions', 'showToast', `${source}\nreturn renderAppointmentConfirmations;`)(escapeHtml, async () => [], () => {})(document.querySelector('#host'), 'org', 'default');
  }, [CONFIRMATIONS, messages]);
  await page.locator('#csApptConfirmMessage [data-field=body]').waitFor();
  const save = () => page.click('#csApptConfirmSave');
  await page.check('#csApptConfirmEnabled'); await save();
  assert.deepEqual((await last(page, 1)).messages, messages);
  // A text without its link gets it when it is sent, so it is shown.
  assert.match(await page.locator('#csApptConfirmMessage [data-me-tail]').innerText(), /\/v1\/appointments\/public\//);
  await page.click('#csApptConfirmMessage [data-me-tool=channel-email]'); await write(page, 'body', 'x', '#csApptConfirmMessage'); await save();
  assert.deepEqual((await last(page, 2)).messages, { ...messages, email_body: `${BODY}ex` });
  // The text sent when whoever goes says they are on their way is written the same way, beside it.
  await write(page, 'body', 'y', '#csApptOnMyWayMessage'); await save();
  assert.equal((await last(page, 3)).messages.on_my_way_text, `${messages.on_my_way_text}y`);
}));

for (const channel of ['sms', 'email']) test(`a blast (${channel}): what is written is what is sent`, () => place(async (page) => {
  await page.evaluate((channel) => {
    window.answer = (path) => /recipients/.test(path) ? { recipients: [{ key: 'a', contact_id: 'a', name: 'Ann Lee', first_name: 'Ann', address: 'ann@example.com', excluded: '' }] } : { status: 'ready', senders: [{ id: 's', label: 'Line', address: '+1' }], schedule: false };
    window.blast = window.FirstMateBlast.open({ channel, organizationId: 'org', agent: false, selection: { contact_ids: ['a'] }, launch: async (input) => { window.saved.push(input.message); return { id: 'run' }; }, report: async () => ({ status: 'completed', counts: { total: 1, sent: 1 } }) });
  }, channel);
  await shown(page);
  const words = 'Hi {{first_name}},\n\nsee [our work](https://x.example/w)\n**[Go](https://x.example/a)**\n!{{company_name}}';
  // As the assistant's draft fills it in: one text, untouched until it is sent.
  await page.evaluate(([words, email]) => { document.querySelector('.fmme [data-field=body]').focus(); const data = new DataTransfer(); data.setData('text/plain', words); document.activeElement.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: data, bubbles: true, cancelable: true })); if (email) document.querySelector('.fmme [data-field=subject]').focus(); }, [words, channel === 'email']);
  if (channel === 'email') await page.keyboard.type('Hello');
  await page.click('[data-bl-send]'); await page.click('[data-bl-go]');
  assert.deepEqual(await last(page, 1), { subject: channel === 'email' ? 'Hello' : '', body: words });
}));

for (const kind of ['text', 'email', 'post']) test(`a scheduled ${kind}`, () => place(async (page) => {
  const input = kind === 'text' ? { sender_identity_id: 's', template: BODY } : kind === 'email' ? { subject: SUBJECT, body: BODY } : { post: { text: BODY, title: '', channels: ['facebook'], media_ids: [] } };
  await page.evaluate(([kind, input]) => {
    const start = new Date(Date.now() + 36e5); start.setMinutes(0, 0, 0);
    const item = { id: 'i', event_id: 'e', title: 'Mine', type_id: 'ty', start_at: start.toISOString(), action: { id: 'a', may_change: true, created_by: 'u', label: 'Mine', action_id: kind, type_id: 'ty', revision: 3, input, audience: { kind: 'none' } } };
    window.answer = (path, options) => { if (options.method === 'PATCH') { window.saved.push(options.body.input); return {}; } return /text-setup/.test(path) ? { allowed: true, senders: [{ id: 's', label: '+1', address: '+1' }] } : { items: [item], layers: [{ id: 'l', title: 'L', types: [{ id: 'ty', title: 'Type', action: kind, mark: 'other', color: '#123456', audiences: ['none'] }] }], user_id: 'u', can_manage: true }; };
    const ui = { popover: (anchor, html) => { const el = document.createElement('div'); el.id = 'pop'; el.innerHTML = html; document.body.append(el); return el; }, close: () => document.querySelector('#pop')?.remove(), toast() {} };
    window.schedule = window.__schedule.mount(document.querySelector('#host'), { orgId: 'org', view: { id: 'v', name: 'All' }, style: 'agenda', L: (key, words, values) => words.replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all), esc: (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'), listActions: { ui } });
  }, [kind, input]);
  await page.locator('[data-sch-item]').first().click(); await page.locator('[data-sch-edit]').click(); await shown(page);
  const words = (saved) => kind === 'text' ? saved.template : kind === 'email' ? saved.body : saved.post.text, save = () => page.click('.crm-sch-dlg [type=submit]');
  await page.fill('.crm-sch-dlg [name=label]', 'Other'); await save();
  const sent = await last(page, 1); assert.equal(words(sent), BODY); if (kind === 'email') assert.equal(sent.subject, SUBJECT);
  await page.waitForFunction(() => !document.querySelector('.crm-sch-dlg')); await page.locator('[data-sch-item]').first().click(); await page.locator('[data-sch-edit]').click(); await shown(page);
  await write(page, 'body', 'x'); await save();
  assert.equal(words(await last(page, 2)), `${BODY}x`.trim());
}));
