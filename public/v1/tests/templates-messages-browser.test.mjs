// Templates' Messages tab (docs/architecture/message-editor.md, "The Messages tab"): every text and email the company has
// in the one card list, each opened in the one message editor and saved where its own settings keep it. The records are a
// small stand-in server in the page. MESSAGES_SHOT=<path prefix> keeps pictures.
// node --test tests/templates-messages-browser.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const LIBRARIES = new URL('../../libraries/', import.meta.url);
const slot = {
  id: 'documents.studio.list', style: 'filter_bar', app: 'documents.studio', label: 'Templates list tools', context: ['app'], groups: [{ id: 'search' }, { id: 'filters' }, { id: 'display' }, { id: 'actions' }], accepts: ['search', 'popover'],
  items: [
    { id: 'search', kind: 'search', group: 'search', priority: 100, label: 'Search', action: { type: 'handler', id: 'documents.studio_search' } },
    { id: 'shown', kind: 'popover', group: 'display', priority: 100, label: 'Shown', icon: 'fa-sliders', action: { type: 'handler', id: 'documents.studio_shown' } }
  ]
};
const ON = ['apps.comms', 'comms.sms', 'comms.email', 'comms.voice', 'platform.scheduling', 'apps.feedback', 'platform.money', 'money.invoices', 'platform.website_embed_import', 'lead_forms.contact_form', 'apps.crm', 'crm.automations'];
const ALL = ['template.t2', 'template.t1', 'reply.auto_reply_open', 'reply.auto_reply_closed', 'reply.missed_call_reply', 'confirmation.sms', 'confirmation.email', 'on_my_way', 'feedback.sms', 'feedback.email', 'reminder.before', 'reminder.due', 'form.f1', 'automation.rule:r1.0'];

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(run, { on = ON, may = ['manage_company_settings', 'manage_communications'], route = {}, width = 1280 } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 } }), errors = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (request) => {
    const { pathname } = new URL(request.request().url());
    if (pathname.startsWith('/libraries/')) return request.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body: await readFile(new URL(pathname.slice(11), LIBRARIES)).catch(() => '') });
    return pathname === '/' ? request.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><body style="margin:0"><main id="studio" style="height:900px"></main>' }) : request.fulfill({ status: 204, body: '' });
  });
  await page.goto('http://messages.test/');
  await page.evaluate(({ slot, on, may, route }) => {
    const copy = (value) => JSON.parse(JSON.stringify(value)), refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
    window.__APP = { userOrgId: 'org', userId: 'u', theme: { name: 'Ridge', primary: '#0b6b4f' } };
    window.writes = []; window.navigated = []; window.asked = []; window.opened = [];
    const wrote = (kind, body) => window.writes.push(copy([kind, body]));
    const db = window.db = {
      templates: [{ id: 't1', name: 'Sorry we missed you', channel: 'sms', category: 'calls', subject: '', body: 'Hi {{first_name}}, sorry we missed you.', variables: ['first_name'], active: true }, { id: 't2', name: 'After the job', channel: 'email', category: '', subject: 'Thank you', body: 'It was a pleasure.', variables: [], active: false }],
      messaging: { id: 'm', revision: 4, auto_reply_open: '', auto_reply_closed: 'We are closed.', missed_call_reply: 'We missed your call.', quiet_hours: true },
      visits: { revision: 'v7', settings: { enabled: true, include_portal_link: false, channels: { sms: true, email: false }, messages: { sms_text: 'See you soon.', email_subject: 'Your visit', email_body: 'See you soon.', on_my_way_text: 'On my way.' }, timing: { hours: 24 } } },
      feedback: { revision: 'f2', available_channels: { sms: true, email: true }, settings: { enabled: true, channels: { sms: true, email: true }, delay_days: 3, messages: { sms_text: '', email_subject: 'How did we do?', email_body: 'Tell us.' } } },
      reminders: { enabled: true, steps: [{ id: 'due', offset_days: 0, subject: 'Invoice {invoice} is due', message: 'Hi {customer}, it is due.' }, { id: 'before', offset_days: -3, subject: 'Soon', message: 'Soon due.' }] },
      forms: [{ id: 'f1', name: 'Contact form', status: 'live', definition: { settings: { customer_email: { enabled: true, subject: 'We got it', intro: 'We will call you.' } } } }, { id: 'f2', name: 'Silent form', status: 'live', definition: { settings: {} } }],
      automations: { entries: [{ ref: 'rule:r1', title: 'Welcome a new lead', enabled: true, actions: [{ message: { channel: 'sms', subject: '', text: 'Welcome!' } }, { label: 'Make a task' }] }] }
    };
    const answer = async (path, { method = 'GET', body } = {}) => {
      path = path.replace(/^https?:\/\/[^/]+\/v1\//, '');
      if (window.broken?.test(path)) refuse(500, 'Broken');
      if (path.endsWith('/slots')) return { declarations: [slot], defaults: { [slot.id]: slot.items }, library: {}, overlays: {}, version: '1' };
      if (path.startsWith('feedback/')) {
        if (method === 'PUT') { if (body.expected_revision !== db.feedback.revision) refuse(409, 'Changed'); wrote('feedback', body); const { expected_revision, ...settings } = body; db.feedback = { ...db.feedback, revision: `${db.feedback.revision}+`, settings }; }
        return copy(db.feedback);
      }
      if (path.startsWith('forms/')) return copy({ forms: db.forms });
      if (path.includes('/inventory?messages=1')) return copy(db.automations);
      return {};
    };
    window.PlatformAPI = { request: answer, orgs: { portalState: async () => ({}), get: async () => ({ organization: { name: 'Ridge Roofing' } }) }, branches: { get: async () => ({ data: {} }) }, branchModules: { get: async () => ({ data: {} }) }, brandingMedia: { list: async () => ({ media: [] }) },
      appointments: { settings: async () => copy(db.visits), saveSettings: async (_org, _branch, body) => { if (body.expected_revision !== db.visits.revision) refuse(409, 'Changed'); wrote('visits', body); const { expected_revision, ...settings } = body; db.visits = { revision: `${db.visits.revision}+`, settings }; return copy(db.visits); } } };
    window.PaymentsAPI = { request: async (path, options) => { if (options?.method === 'PUT') { wrote('reminders', options.body); Object.assign(db.reminders, copy(options.body)); } return copy({ reminders: db.reminders }); } };
    window.CommsAPI = {
      templates: {
        list: async () => { if (window.broken?.test('templates')) refuse(500, 'Broken'); return copy({ templates: db.templates }); },
        create: async (_org, body) => { wrote('create', body); if (!body.body) refuse(400, 'body'); const template = { id: `n${db.templates.length + 1}`, category: '', active: true, ...copy(body) }; db.templates.push(template); return copy({ template }); },
        update: async (_org, id, body) => { wrote(`update ${id}`, body); return copy({ template: Object.assign(db.templates.find((one) => one.id === id), copy(body)) }); },
        remove: async (_org, id) => { wrote(`remove ${id}`, null); db.templates = db.templates.filter((one) => one.id !== id); return {}; }
      },
      customer: async (_org, path, body, method) => { if (method === 'PUT') { if (body.revision !== db.messaging.revision) refuse(409, 'Changed'); wrote('replies', body); db.messaging = { ...copy(body.policy), id: 'm', revision: body.revision + 1 }; return { policy: copy(db.messaging) }; } return { messaging: copy(db.messaging) }; }
    };
    window.FirstMateAutomationEditor = { open: (options) => window.opened.push(options.target) };
    window.FirstMateEmbeddableApps = { registerApp: (app) => { if (app.id !== undefined || !window.studioApp) window.studioApp = window.studioApp || app; }, need: async () => window.FirstMateMessageEditor };
    window.may = may; window.on = on;
    let handler = null;
    const navigation = {
      route: { tab: 'documents_studio', ...route },
      set(patch, push) { const was = { ...this.route }; for (const [key, value] of Object.entries(patch)) if (value === null || value === '' || value === undefined) delete this.route[key]; else this.route[key] = value; if (push) this.past.push(was); },
      past: [], push(patch) { this.set(patch, true); }, replace(patch) { this.set(patch, false); },
      navigate(patch) { window.navigated.push(copy(patch)); },
      async back() { this.route = this.past.pop(); this.applying = true; const done = handler(this.route); this.applying = false; await done; },
      registerHandler(_id, { apply }) { handler = apply; queueMicrotask(() => apply(this.route)); return () => {}; }
    };
    window.Portal = {
      navigation, util: { mayUse: (permission) => window.may === null ? null : permission.split('|').some((one) => window.may.includes(one)) },
      capabilities: { current: () => ({ effective_by_key: Object.fromEntries(window.on.map((key) => [key, true])) }) },
      ui: { showToast: (...words) => window.asked.push(['toast', ...words]), confirm: async (words) => { window.asked.push(['confirm', words]); return true; } }
    };
  }, { slot, on, may, route });
  for (const file of ['conditions/conditions', 'app-runtime/slot-resolve', 'app-runtime/app-slots', 'documents-api/documents-api', 'brand-kit/brand-kit', 'editor-frame/editor-frame', 'message-editor/message-format', 'message-editor/message-editor', 'communications-templates/communications-templates', 'apps/documents/template-editor']) await page.addScriptTag({ url: `http://messages.test/libraries/${file}.js` });
  await page.evaluate(() => {
    const api = window.DocumentsAPI, none = (key) => ({ list: async () => ({ [key]: [] }) });
    Object.assign(api, { request: async () => ({ tags: [] }), themes: none('themes'), workflows: none('workflows'), folders: none('folders'), catalog: { get: async () => ({ capabilities: {} }) }, templates: none('templates'),
      documents: { types: async () => ({ types: [], assignments: {} }), settings: async () => ({ settings: {} }) } });
    window.studioApp = null;
  });
  await page.addScriptTag({ url: 'http://messages.test/libraries/apps/documents/studio.js' });
  await page.evaluate(() => { window.studio = window.studioApp.mount({ root: document.querySelector('#studio'), orgId: 'org' }); });
  await run(page);
  assert.deepEqual(errors, []);
  await page.close();
}
const cards = (page) => page.locator('[data-card=message]').evaluateAll((all) => all.map((card) => card.dataset.cardId));
const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const ready = (page) => page.locator('[data-card=message]').first().waitFor();
const openCard = async (page, id) => { await card(page, id).locator('[data-card-open]').click(); await page.locator('[data-studio-space=message] .fmme [data-field=body]').waitFor(); };
const field = (page, name) => page.locator(`[data-studio-space=message] .fmme [data-field=${name}]`);
const type = async (page, name, words) => { await field(page, name).click(); await page.keyboard.press('Control+End'); await page.keyboard.type(words); };
const writes = async (page, count) => { await page.waitForFunction((n) => window.writes.length >= n, count); return page.evaluate(() => window.writes); };
const back = async (page) => { await page.locator('[data-studio-space=message]').getByRole('button', { name: 'Messages', exact: true }).click(); await page.locator('[data-studio-space=message]').waitFor({ state: 'detached' }); };
const route = (page) => page.evaluate(() => ({ ...window.Portal.navigation.route }));
const shot = (page, name) => process.env.MESSAGES_SHOT ? page.screenshot({ path: `${process.env.MESSAGES_SHOT}-${name}.png` }) : null;
const HERE = { studioSection: 'messages' };

test('one list: what the team picks, then what FirstMate sends, with small marks', () => open(async (page) => {
  await ready(page);
  await page.locator('[data-card=message]').nth(13).waitFor();
  await shot(page, 'list');
  assert.deepEqual(await cards(page), ALL);
  const marks = await page.locator('[data-card=message]').evaluateAll((all) => Object.fromEntries(all.map((one) => [one.dataset.cardId, one.querySelector('.fmsg-mark')?.textContent || '']).filter(([, mark]) => mark)));
  assert.deepEqual(marks, { 'template.t2': 'Off', 'reply.auto_reply_open': 'Not written', 'confirmation.email': 'Off', 'feedback.sms': 'Not written' });
  assert.match(await card(page, 'reminder.before').innerText(), /3 days before it is due[\s\S]*Email · Payment reminders/);
  assert.match(await card(page, 'template.t1').locator('.fmsg-pic').innerText(), /sorry we missed you/, 'the message itself, small');
  assert.equal(await card(page, 'template.t1').locator('.fmsg-pic [inert] [data-field=body], .fmsg-pic [inert][data-field=body]').count(), 1, 'a picture, not an editor');
  // Search reads the words too; Shown has the two kinds and who sends them, and nothing archived.
  const search = page.locator('[data-slot-item=search]');
  await search.fill('pleasure');
  await page.waitForFunction(() => document.querySelectorAll('[data-card=message]').length === 1);
  assert.deepEqual(await cards(page), ['template.t2']);
  await search.fill('');
  await page.waitForFunction(() => document.querySelectorAll('[data-card=message]').length === 14);
  await page.locator('[data-slot-item=shown]').click();
  const option = (id) => page.locator(`.fm-slot-shown [data-shown-option="${id}"]`);
  assert.equal(await option('archived').count(), 0);
  await option('sms').click(); await option('reminders').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-card=message]').length === 4);
  assert.deepEqual(await cards(page), ['template.t2', 'confirmation.email', 'feedback.email', 'form.f1']);
  await page.keyboard.press('Escape');
}, { route: HERE }));

test('each message is saved to the record it lives in, and nothing else in it changes', () => open(async (page) => {
  await ready(page);
  const until = async (kind) => { await page.waitForFunction((name) => window.writes.some(([one]) => one === name), kind); return page.evaluate((name) => window.writes.findLast(([one]) => one === name)[1], kind); };
  const change = async (id, words, kind, name = 'body') => { await openCard(page, id); await type(page, name, words); const sent = await until(kind); await back(page); return sent; };

  let sent = await change('template.t1', ' Call us.', 'update t1');
  assert.equal(sent.body, 'Hi {{first_name}}, sorry we missed you. Call us.');
  assert.deepEqual(sent.variables, ['first_name']);
  assert.match(await card(page, 'template.t1').locator('.fmsg-pic').innerText(), /Call us\./, 'the card has the new words');

  sent = await change('reply.auto_reply_open', 'We are here.', 'replies');
  assert.equal(sent.revision, 4);
  assert.deepEqual(sent.policy, { auto_reply_open: 'We are here.', auto_reply_closed: 'We are closed.', missed_call_reply: 'We missed your call.', quiet_hours: true });
  assert.equal(await card(page, 'reply.auto_reply_open').locator('.fmsg-mark').count(), 0, 'it is written now');

  sent = await change('confirmation.email', ' soon', 'visits', 'subject');
  assert.deepEqual(sent, { enabled: true, include_portal_link: false, channels: { sms: true, email: false }, timing: { hours: 24 }, messages: { sms_text: 'See you soon.', email_subject: 'Your visit soon', email_body: 'See you soon.', on_my_way_text: 'On my way.' }, expected_revision: 'v7' });

  sent = await change('feedback.sms', 'How was it?', 'feedback');
  assert.equal(sent.messages.sms_text, 'How was it?'); assert.equal(sent.messages.email_body, 'Tell us.'); assert.equal(sent.delay_days, 3); assert.equal(sent.expected_revision, 'f2');

  sent = await change('reminder.due', ' Thanks.', 'reminders');
  assert.deepEqual(sent.steps, [{ id: 'due', offset_days: 0, subject: 'Invoice {invoice} is due', message: 'Hi {customer}, it is due. Thanks.' }, { id: 'before', offset_days: -3, subject: 'Soon', message: 'Soon due.' }]);

  // Opened and closed again, nothing is saved.
  const count = (await writes(page, 0)).length;
  await openCard(page, 'on_my_way'); await back(page);
  assert.equal((await writes(page, 0)).length, count);
}, { route: HERE }));

test('the address opens it, Back closes it, and its other settings are a link', () => open(async (page) => {
  await field(page, 'body').waitFor();
  assert.match(await field(page, 'body').innerText(), /it is due/);
  assert.deepEqual(await route(page), { tab: 'documents_studio', studioSection: 'messages', studioDocument: 'message:reminder.due' });
  await shot(page, 'open');
  assert.equal(await page.getByRole('button', { name: 'More' }).isVisible().catch(() => false), false, 'no empty menu where the buttons fit');
  await page.locator('[data-studio-space=message]').getByRole('button', { name: 'Settings' }).click();
  assert.deepEqual((await page.evaluate(() => window.navigated)).at(-1), { tab: 'company_settings', sub: 'money', settingsView: 'payments', settingsEntity: '' });
  await back(page);
  assert.equal((await route(page)).studioDocument, undefined);
  await openCard(page, 'feedback.email');
  assert.equal((await route(page)).studioDocument, 'message:feedback.email');
  await page.evaluate(() => window.Portal.navigation.back());
  await page.locator('[data-studio-space=message]').waitFor({ state: 'detached' });
  // A form's email and an automation's text are changed in what they belong to.
  await card(page, 'automation.rule:r1.0').locator('[data-card-open]').click();
  assert.deepEqual(await page.evaluate(() => window.opened), [{ ref: 'rule:r1' }]);
  assert.equal(await page.locator('[data-studio-space=message]').count(), 0);
}, { route: { ...HERE, studioDocument: 'message:reminder.due' } }));

test('New makes a text or an email, kept once it has words; a template is renamed, duplicated and deleted', () => open(async (page) => {
  await ready(page);
  // Without the flow player (not on this page) New is its menu; the picker offers the same two.
  const start = async (label) => { await page.locator('[data-studio-new]').click(); await page.getByRole('menuitem', { name: label, exact: true }).click(); await field(page, 'body').waitFor(); };
  await start('Email');
  await back(page);
  assert.deepEqual(await writes(page, 0), [], 'a message without words is not one');
  await start('Text');
  await type(page, 'body', 'Hello there');
  const [[kind, sent]] = await writes(page, 1);
  assert.equal(kind, 'create'); assert.equal(sent.channel, 'sms'); assert.match('Hello there', new RegExp(`^${sent.body}`));
  await page.waitForFunction(() => window.db.templates.at(-1).body === 'Hello there');
  assert.equal((await route(page)).studioDocument, 'message:template.n3');
  await page.locator('[data-studio-space=message] .efr-name').fill('Greeting'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.db.templates.at(-1).name === 'Greeting');
  assert.equal(await page.evaluate(() => window.db.templates.at(-1).body), 'Hello there');
  await back(page);
  assert.match(await card(page, 'template.n3').innerText(), /Greeting/);

  const pick = async (id, label) => { await card(page, id).locator('[data-card-menu]').click(); await page.getByRole('menuitem', { name: label }).or(page.getByRole('menuitem', { name: label, exact: true })).first().click(); };
  await pick('template.n3', 'Duplicate');
  await card(page, 'template.n4').waitFor();
  await pick('template.n4', 'Delete');
  await card(page, 'template.n4').waitFor({ state: 'detached' });
  assert.deepEqual((await page.evaluate(() => window.writes)).at(-1), ['remove n4', null]);
  // What FirstMate sends by itself has no name or copy of its own here.
  await card(page, 'feedback.sms').locator('[data-card-menu]').click();
  const items = await page.getByRole('menu').innerText();
  assert.doesNotMatch(items, /Rename|Duplicate|Delete/); assert.match(items, /Settings/);
}, { route: HERE }));

test('two people in one message: neither loses words without being asked', () => open(async (page) => {
  await ready(page);
  await openCard(page, 'reply.auto_reply_closed');
  // Another message in the same record changed: saved together. The same one changed: asked.
  await page.evaluate(() => { Object.assign(window.db.messaging, { revision: 9, missed_call_reply: 'Theirs.' }); });
  await type(page, 'body', ' Bye.');
  const [[, sent]] = await writes(page, 1);
  assert.equal(sent.revision, 9); assert.equal(sent.policy.missed_call_reply, 'Theirs.'); assert.equal(sent.policy.auto_reply_closed, 'We are closed. Bye.');
  await page.evaluate(() => { Object.assign(window.db.messaging, { revision: 20, auto_reply_closed: 'Their words.' }); });
  await type(page, 'body', ' Again.');
  const theirs = page.getByRole('button', { name: /Load theirs/i });
  await theirs.waitFor();
  await shot(page, 'conflict');
  assert.equal(await page.evaluate(() => window.db.messaging.auto_reply_closed), 'Their words.');
  await theirs.click();
  await page.waitForFunction(() => /Their words\.$/.test(document.querySelector('[data-studio-space=message] [data-field=body]').innerText.trim()));
}, { route: HERE }));

test('one place that cannot be read hides nothing else', () => open(async (page) => {
  await ready(page);
  await page.evaluate(() => { window.broken = /feedback|templates/; window.studio.setActive(true); });
  await page.waitForTimeout(500);
  assert.equal((await cards(page)).length, 14, 'what was read before stays');
}, { route: HERE }));

test('on a phone what the row has no room for is in its menu', () => open(async (page) => {
  await field(page, 'body').waitFor();
  assert.equal(await page.locator('[data-studio-space=message] [data-editor-action=settings]').isVisible(), false);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  assert.equal((await page.evaluate(() => window.navigated)).at(-1).settingsView, 'confirmations');
}, { route: { ...HERE, studioDocument: 'message:confirmation.email' }, width: 390 }));

const tab = (page) => page.getByText('Messages', { exact: true }).count();
test('only what this person may change, with its app on', async () => {
  await open(async (page) => {
    await ready(page);
    assert.deepEqual(await cards(page), ['reply.auto_reply_open', 'reply.auto_reply_closed'], 'who answers the company\'s texts has only those');
  }, { route: HERE, may: ['manage_communications'], on: ['apps.comms', 'comms.sms'] });
  await open(async (page) => {
    await page.locator('[data-studio-new]').waitFor();
    assert.equal(await tab(page), 0, 'no permission, no tab');
  }, { route: HERE, may: [] });
  await open(async (page) => {
    await page.locator('[data-studio-new]').waitFor();
    assert.equal(await tab(page), 0, 'no app, no tab');
  }, { route: HERE, on: [] });
  await open(async (page) => {
    await ready(page);
    assert.deepEqual(await cards(page), ['template.t2', 'feedback.sms', 'feedback.email']);
    assert.equal(await tab(page), 1);
  }, { route: HERE, on: ['apps.comms', 'comms.email', 'apps.feedback'] });
});
