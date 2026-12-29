// The one message editor (docs/architecture/message-editor.md) in Chromium: typing, values, links, buttons, pictures,
// undo, and that a message nobody changed is saved back byte for byte. No server: nothing is sent.
// MESSAGE_EDITOR_SCREENSHOTS keeps pictures.
// node --test tests/message-editor-browser.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const SHOTS = process.env.MESSAGE_EDITOR_SCREENSHOTS || '';
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/portal/theme.css"><style>body{margin:20px;font-family:system-ui,sans-serif;background:var(--fm-surface,#fff)}#host{max-width:640px}</style>
<script>window.__APP={orgId:'org_test',userId:'u1',theme:{name:'Ridge Roofing',primary:'#0b6b4f'}};
window.PlatformAPI={contacts:{list:async(org,{q})=>({contacts:[{id:'c1',name:'Dana Whitfield',email:'dana@example.com',phone:'5135550101'},{id:'c2',name:'Sam Ortiz',phone:'5135550102'}].filter(c=>!q||c.name.toLowerCase().includes(q.toLowerCase()))})}};</script>
<script src="/libraries/editor-frame/editor-frame.js"></script><script src="/libraries/message-editor/message-format.js"></script><script src="/libraries/message-editor/message-editor.js"></script>
</head><body><div id="host"></div><script>
window.changes=[];window.start=(o)=>{document.querySelector('#host').innerHTML='';window.changes=[];window.ed=FirstMateMessageEditor.mount(document.querySelector('#host'),{...o,onChange:(v)=>window.changes.push(v)});return true;};
</script></body></html>`;
const VARS = ['first_name', 'customer_name', 'company_name', { key: 'link', sample: 'https://ridge.example/f/1' }];

let browser;
before(async () => { if (SHOTS) await mkdir(SHOTS, { recursive: true }); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' }); });
after(() => browser?.close());
async function open(options, view = {}) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 820 }, permissions: ['clipboard-read', 'clipboard-write'], ...view }), page = await context.newPage();
  page.errors = []; page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => page.errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (url.hostname !== 'fm.test') return route.fulfill({ status: 204, body: '' });
    try { await route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); } catch { await route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('https://fm.test/');
  await page.evaluate((given) => window.start(given), options);
  page.body = page.locator('#host [data-field=body]');
  page.value = () => page.evaluate(() => window.ed.value);
  return page;
}
const done = async (page) => { assert.deepEqual(page.errors, []); await page.context().close(); };
const caretTo = (page, name, offset) => page.evaluate(([field, at]) => { const el = document.querySelector(`#host [data-field=${field}]`); el.focus(); const s = getSelection(); s.selectAllChildren(el); at === 'end' ? s.collapseToEnd() : s.collapseToStart(); for (let i = 0; i < (at === 'end' ? 0 : at); i++) s.modify('move', 'forward', 'character'); }, [name, offset]);
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(260); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

test('a message nobody changed is exactly what was stored, whatever is in it', async () => {
  for (const body of ['', 'Hi {{first_name}}', 'Hi {{ first_name }},\r\n\r\nThanks  \r\n', 'a\r\nb\nc\rd', '{{', '}} {{x', '{{unknown_key}}{{first_name}}{{first_name}}', '\n\n{{link}}\n', '  lead and trail  ', 'tab\there \u00a0 nbsp \u200b', '[Pay](https://x.co) **[Go]({{link}})**\n**[Go]({{link}})**\n![Roof](https://x.co/a.png)\n', '😀 {{first_name}} é', '**bold** _it_ <b>x</b> &amp;']) {
    const page = await open({ channels: ['email'], value: { subject: ` ${body.slice(0, 9).replace(/\s/g, ' ')} `, body }, variables: VARS });
    assert.equal((await page.value()).body, body);
    // Looking at it, moving through it and leaving it change nothing.
    await caretTo(page, 'body', 3); await page.keyboard.press('ArrowRight'); await page.keyboard.press('End'); await caretTo(page, 'subject', 1);
    // Written and taken back is the first text again, its line breaks included.
    await caretTo(page, 'body', 'end'); await page.keyboard.type('zz'); assert.equal((await page.value()).body.replace(/\r\n?/g, '\n'), `${body.replace(/\r\n?/g, '\n')}zz`);
    await page.keyboard.press('Control+z'); assert.equal((await page.value()).body, body);
    await done(page);
  }
});

test('typing, new lines, deleting and undo write the text', async () => {
  const page = await open({ channels: ['sms'], value: 'Hi {{first_name}}!', variables: VARS });
  assert.equal(await page.body.innerText().then((t) => t.replace(/\ufeff/g, '')), 'Hi Alex!');
  await caretTo(page, 'body', 'end');
  await page.keyboard.type(' See you'); await page.keyboard.press('Enter'); await page.keyboard.type('soon');
  assert.equal((await page.value()).body, 'Hi {{first_name}}! See you\nsoon');
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.type('Bye');
  assert.equal((await page.value()).body, 'Hi {{first_name}}! See you\nsoon\n\nBye');
  await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace');
  assert.equal((await page.value()).body, '');
  await page.keyboard.type('New'); assert.equal((await page.value()).body, 'New');
  for (let i = 0; i < 12; i++) await page.keyboard.press('Control+z');
  assert.equal((await page.value()).body, 'Hi {{first_name}}!');
  await page.keyboard.press('Control+Shift+z'); assert.notEqual((await page.value()).body, 'Hi {{first_name}}!');
  await done(page);
});

test('"{" offers the values by name; a value is one thing that is swapped, copied or removed', async () => {
  const page = await open({ channels: ['sms'], value: '', variables: VARS });
  await page.body.click(); await page.keyboard.type('Hi {');
  await page.waitForSelector('.fmme-pop.is-open'); await shot(page, 'value-picker');
  const words = await page.locator('.fmme-pop').innerText(); assert.match(words, /First name/); assert.doesNotMatch(words, /first_name|\{\{/);
  await page.keyboard.type('comp'); assert.equal(await page.locator('.fmme-pop.is-open .fmme-opt').count(), 1);
  await page.keyboard.press('Enter'); assert.equal((await page.value()).body, 'Hi {{company_name}}');
  await page.keyboard.type(', hello {'); await page.keyboard.press('Escape'); await page.keyboard.type('x');
  assert.equal((await page.value()).body, 'Hi {{company_name}}, hello {x');
  await page.waitForTimeout(250);
  await page.locator('#host .fmme-chip').click(); await page.locator('.fmme-pop.is-open .fmme-opt', { hasText: 'First name' }).click();
  assert.equal((await page.value()).body, 'Hi {{first_name}}, hello {x');
  await page.keyboard.press('Control+a'); await page.keyboard.press('Control+c'); await page.keyboard.press('End'); await page.keyboard.press('Control+End'); await page.keyboard.press('Control+v');
  assert.equal((await page.value()).body, 'Hi {{first_name}}, hello {xHi {{first_name}}, hello {x');
  await page.evaluate(() => window.ed.set({ body: 'A {{first_name}} B' })); await caretTo(page, 'body', 'end');
  await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  assert.equal((await page.value()).body, 'A ');
  await page.waitForTimeout(250); await page.locator('[data-me-tool=value]').click(); await page.locator('.fmme-pop.is-open .fmme-opt', { hasText: 'Customer name' }).click();
  assert.equal((await page.value()).body, 'A {{customer_name}}');
  await done(page);
});

test('an email holds a link, a button and a picture, drawn as they arrive', async () => {
  const page = await open({ channels: ['email'], value: { subject: 'Hello {{first_name}}', body: 'Hi {{first_name}},\nLook' }, variables: VARS });
  await caretTo(page, 'body', 'end'); await page.keyboard.type(' ');
  await page.locator('[data-me-tool=link]').click(); await page.locator('.fmme-pop input[name=words]').fill('our work'); await page.locator('.fmme-pop input[name=url]').fill('ridge.example/work'); await shot(page, 'link'); await page.keyboard.press('Enter');
  assert.equal((await page.value()).body, 'Hi {{first_name}},\nLook [our work](https://ridge.example/work)');
  await page.waitForTimeout(250); await page.locator('[data-me-tool=button]').click(); await page.locator('.fmme-pick button').click(); await page.locator('.fmme-pop input[name=words]').fill('Leave feedback'); await page.locator('.fmme-foot .is-main').click();
  assert.equal((await page.value()).body, 'Hi {{first_name}},\nLook [our work](https://ridge.example/work)\n**[Leave feedback]({{link}})**\n');
  await page.keyboard.type('Bye'); assert.match((await page.value()).body, /\*\*\nBye$/);
  await shot(page, 'email');
  await page.waitForTimeout(250); await page.locator('#host .fmme-atom', { hasText: 'our work' }).click(); await page.locator('.fmme-pop [data-remove]').click();
  assert.equal((await page.value()).body, 'Hi {{first_name}},\nLook \n**[Leave feedback]({{link}})**\nBye');
  await done(page);
});

test('an address that is not one is refused', async () => {
  const page = await open({ channels: ['email'], value: { subject: '', body: '' }, variables: VARS });
  await page.locator('[data-me-tool=link]').click(); await page.locator('.fmme-pop input[name=words]').fill('x'); await page.locator('.fmme-pop input[name=url]').fill('nothing'); await page.locator('.fmme-foot .is-main').click();
  assert.equal(await page.locator('.fmme-pop input[aria-invalid=true]').count(), 1); assert.equal((await page.value()).body, '');
  await done(page);
});

test('the count is of what is sent; one customer after another fills the values', async () => {
  const page = await open({ channels: ['sms'], value: `{{customer_name}} ${'a'.repeat(155)}`, variables: VARS });
  assert.match(await page.locator('[data-me-count]').innerText(), /167 · 2 texts/);
  await page.locator('[data-me-tool=sample]').click(); await page.locator('.fmme-pop .fmme-opt', { hasText: 'Dana' }).waitFor(); await shot(page, 'samples');
  await page.locator('.fmme-pop input').fill('sam'); await page.waitForFunction(() => document.querySelectorAll('.fmme-pop.is-open .fmme-opt').length === 1); await page.locator('.fmme-pop .fmme-opt').click();
  assert.match(await page.body.innerText(), /Sam Ortiz/); assert.match(await page.locator('[data-me-count]').innerText(), /165 · 2 texts/);
  assert.equal((await page.value()).body, `{{customer_name}} ${'a'.repeat(155)}`); assert.equal(await page.evaluate(() => window.changes.length), 0);
  await done(page);
});

test("the assistant's draft is one undo, and the place's own inputs are written", async () => {
  const page = await open({ channels: ['email'], value: { subject: 'S', body: 'B' }, variables: VARS });
  await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<input type="hidden" id="s"><input type="hidden" id="b">'); const s = document.querySelector('#s'), b = document.querySelector('#b'); s.value = 'Sub'; b.value = 'one\r\ntwo'; window.heard = []; document.addEventListener('input', (e) => { if (e.target.type === 'hidden') window.heard.push(e.target.id); }); window.ed.destroy(); window.ed = FirstMateMessageEditor.mount(document.querySelector('#host'), { channels: ['email'], fields: { subject: s, body: b }, variables: ['first_name'] }); });
  assert.deepEqual(await page.evaluate(() => window.heard), []);
  await page.evaluate(() => window.ed.apply({ subject: 'New', text: 'Hi {{first_name}}' })); await shot(page, 'applied');
  assert.deepEqual(await page.evaluate(() => [document.querySelector('#s').value, document.querySelector('#b').value, window.heard]), ['New', 'Hi {{first_name}}', ['s', 'b']]);
  await page.evaluate(() => window.ed.undo());
  assert.deepEqual(await page.evaluate(() => [document.querySelector('#s').value, document.querySelector('#b').value]), ['Sub', 'one\r\ntwo']);
  await done(page);
});

test('two channels in one editor, opened large and closed again', async () => {
  const page = await open({ channels: ['sms', 'email'], value: { sms: { body: 'Text {{first_name}}' }, email: { subject: 'Subj', body: 'Mail' } }, variables: VARS, label: 'Appointment confirmation' });
  await page.locator('[data-me-tool=channel-email]').click(); assert.equal(await page.locator('#host [data-field=subject]').innerText(), 'Subj');
  await page.locator('[data-me-tool=large]').click(); await page.waitForSelector('.fmme-large.is-open .fmme[data-size=large]'); await shot(page, 'large-email');
  await page.locator('.fmme-large [data-field=body]').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' more');
  assert.equal((await page.value()).email.body, 'Mail more'); assert.equal(await page.locator('#host [data-field=body]').innerText(), 'Mail more');
  await page.locator('.fmme-large [data-editor-mode=sms]').click(); await shot(page, 'large-text');
  await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.fmme-large')); assert.equal(await page.evaluate(() => window.ed.channel), 'sms');
  await done(page);
});

test('opened large, every message has its own conversation with the assistant', async () => {
  const keys = async (options) => {
    const page = await open({ value: { body: 'Hi' }, variables: VARS, ...options });
    await page.evaluate(() => { window.about = null; const frame = window.FirstMateEditorFrame, real = frame.workspace; frame.workspace = (place, given) => { window.about = given.subject; return real.call(frame, place, given); }; });
    await page.locator('[data-me-tool=large]').click(); await page.waitForSelector('.fmme-large.is-open');
    const about = await page.evaluate(() => window.about); await done(page); return about;
  };
  // Only which message it is: never an id the server would read as another kind of record.
  assert.deepEqual(await keys({ key: 'cmt_1' }), { message_key: 'cmt_1' });
  const one = await keys({}), other = await keys({});
  assert.match(one.message_key, /^once\.[a-z0-9]+$/); assert.notEqual(one.message_key, other.message_key);
});

test('on a phone, in the dark', async () => {
  const page = await open({ channels: ['sms', 'email'], value: { sms: { body: 'Hi {{first_name}}, we are on our way. {{company_name}}' }, email: { subject: 'On our way', body: 'Hi {{first_name}},\n\nWe are on our way.\n**[See the visit]({{link}})**\n{{nobody}}' } }, variables: VARS }, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  await page.evaluate(() => { document.documentElement.dataset.fmTheme = 'dark'; }); await shot(page, 'phone-dark-text');
  await page.locator('[data-me-tool=channel-email]').tap(); await shot(page, 'phone-dark-email');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('[data-me-tool=large]').tap(); await page.waitForSelector('.fmme-large.is-open .fmme[data-size=large]'); await shot(page, 'phone-dark-large');
  await done(page);
});

test('the company is the organization by name, and a blast\'s company is the customer\'s own', async () => {
  const page = await open({ channels: ['email'], value: { subject: 'Hi', body: 'From {{company_name}}' }, look: { name: 'Default Branch' }, variables: ['company_name'] });
  await page.evaluate(() => { window.PlatformAPI.orgs = { get: async () => ({ organization: { name: 'Ridge Roofing LLC' } }) }; window.start({ channels: ['email'], value: { subject: 'Hi', body: 'From {{company_name}}' }, look: { name: 'Default Branch' }, variables: ['company_name'] }); });
  await page.waitForFunction(() => document.querySelector('.fmme-mail-who b')?.textContent === 'Ridge Roofing LLC');
  assert.equal(await page.locator('.fmme-chip').innerText(), 'Ridge Roofing LLC');
  await page.evaluate(() => window.start({ channels: ['sms'], value: { body: 'For {{company_name}}' }, variables: [{ key: 'company_name', as: 'customer_company' }], samples: [{ id: 'a', name: 'Ann Lee', company_name: 'Lee Homes' }, { id: 'b', name: 'Bob Ray' }] }));
  assert.equal(await page.locator('.fmme-chip').innerText(), 'Lee Homes');
  await page.evaluate(() => window.ed.setSamples([{ id: 'b', name: 'Bob Ray' }]));
  assert.equal(await page.locator('.fmme-chip').innerText(), 'Customer company');
  assert.match(await page.locator('.fmme-chip').getAttribute('class'), /is-empty/);
  assert.deepEqual(page.errors, []);
});

test('the page\'s assistant knows the message on the screen and writes in it as one undo step', async () => {
  const page = await open({ channels: ['sms'], value: { body: 'Hi' }, variables: VARS });
  await page.evaluate(() => { window.PlatformAssistant = { parts: {}, provideContext(key, read) { this.parts[key] = read; return () => delete this.parts[key]; }, watchTurns(listener) { this.tell = listener; return () => { this.tell = null; }; } }; });
  await page.evaluate((variables) => window.start({ channels: ['sms', 'email'], label: 'Feedback request', value: { sms: { body: 'Hi {{first_name}}' }, email: { subject: 'Hello', body: 'Dear' } }, variables }), VARS);
  const open_ = () => page.evaluate(() => window.PlatformAssistant.parts.open_message());
  assert.deepEqual(await open_(), { channel: 'sms', place: 'Feedback request', text: 'Hi {{first_name}}', values: ['first_name', 'customer_name', 'company_name', 'link'], max: 1600 });
  await page.evaluate(() => window.PlatformAssistant.tell('done', { data: { renders: [{ type: 'agentic_widget', widget: 'message', open: true, set: { message_text: 'Hi {{first_name}}, how did we do?' } }] } }));
  assert.equal((await page.value()).sms.body, 'Hi {{first_name}}, how did we do?');
  await page.evaluate(() => window.ed.undo());
  assert.equal((await page.value()).sms.body, 'Hi {{first_name}}');
  await page.evaluate(() => window.ed.setChannel('email'));
  assert.equal((await open_()).subject, 'Hello');
  // Gone from the page, gone for the assistant; a place that is filled its own way never says it.
  await page.evaluate(() => window.ed.destroy());
  assert.deepEqual(await page.evaluate(() => Object.keys(window.PlatformAssistant.parts)), []);
  await page.evaluate(() => window.start({ channels: ['sms'], value: { body: '' }, variables: [], assistant: false }));
  assert.deepEqual(await page.evaluate(() => Object.keys(window.PlatformAssistant.parts)), []);
  await done(page);
});
