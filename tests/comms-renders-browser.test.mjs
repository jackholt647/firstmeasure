// GP-748: the page's side of the assistant in Communications (public/libraries/platform-assistant/comms-renders.js and
// its use in platform-assistant.js): a draft is handed to the reply box on the screen, opened first when it is not the one
// open; the calling panel opens and never dials; what could not be done is said under the reply with the words kept.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const FILES = { '/markdown.js': read('doc-markdown/firstmate-markdown.js'), '/platform-assistant.js': read('platform-assistant/platform-assistant.js'), '/comms-renders.js': read('platform-assistant/comms-renders.js') };
const ORIGIN = 'http://fm.test';
// A stand-in reply box: takes a draft for the conversation it has open, as the inbox's does.
const BOX = `window.offers = 0; window.box = { open: '', text: '' };
  addEventListener('fm:comms:draft', (event) => { offers++; const d = event.detail; if (d.conversation_id ? d.conversation_id !== box.open : box.open !== 'new') return; event.preventDefault(); box.text = d.text; box.draft = d; });`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}#host{display:flex;width:900px;height:700px}</style>
<script>${BOX}
  window.visits = []; window.calls = []; window.reply = null; window.sent = []; window.__APP = { userOrgId: 'org_1' };
  window.Portal = { CallTray: { open: async (input) => { calls.push({ in: 'portal', input }); } } };
  window.navigate = { arrive: true, delay: 0, reason: '' };
  window.PlatformNavigator = { context: () => null, playRenders: async (renders) => renders.map(({ target }) => {
    visits.push(target);
    if (navigate.arrive) setTimeout(() => { box.open = target.place?.chatConversation || 'new'; }, navigate.delay);
    return { arrived: navigate.arrive, reason: navigate.reason };
  }) };
</script></head><body><div id="host"></div><script src="/comms-renders.js"></script></body></html>`;
const PROJECT = `<!doctype html><html><body><script>${BOX} window.calls = []; window.Portal = { ProjectCallTray: { open: async (input) => { calls.push(input); } } };</script></body></html>`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: CHROME, headless: true }); });
after(() => browser?.close());
async function withPage(run){
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      if (path === '/project') return route.fulfill({ contentType: 'text/html', body: PROJECT });
      return FILES[path] ? route.fulfill({ contentType: 'text/javascript', body: FILES[path] }) : route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await run(page);
  } finally { await page.close(); }
}
const play = (page, renders) => page.evaluate(async (renders) => {
  const results = await PlatformCommsRenders.play(renders, { navigate: (steps) => PlatformNavigator.playRenders(steps) });
  return { ok: results.map((result) => result.ok), visits, box, offers, calls, context: PlatformCommsRenders.context() };
}, renders);
const reply = { type: 'comms_draft', draft: { conversation_id: 'conv_1', project_id: 'project_1', channel: 'sms', text: 'We can come Tuesday.' } };
const openProject = (page, id) => page.evaluate(async (id) => {
  const frame = document.createElement('iframe'); frame.src = '/project';
  await new Promise((resolve) => { frame.onload = resolve; document.body.append(frame); });
  window.FirstMateProjectWindows = { list: () => [{ projectId: id, active: true, mode: 'window', frame }] };
  window.projectView = frame.contentWindow;
}, id);

test('the conversation on the screen takes the draft at once, with nothing opened', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { box.open = 'conv_1'; });
    const out = await play(page, [reply]);
    assert.deepEqual(out.ok, [true]);
    assert.deepEqual(out.visits, []);
    assert.equal(out.offers, 1);
    assert.deepEqual(out.box.draft, reply.draft);
    assert.deepEqual(out.context, { comms_draft: 'placed', comms_draft_for: 'conv_1' });
  });
});

test('another conversation is opened first, and offered until its reply box is there', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { box.open = 'conv_other'; navigate.delay = 500; });
    const out = await play(page, [reply]);
    assert.deepEqual(out.ok, [true]);
    assert.deepEqual(out.visits, [{ app: 'portal.chat', place: { chatConversation: 'conv_1' } }]);
    assert.equal(out.box.text, 'We can come Tuesday.');
    assert.ok(out.offers > 2);
  });
});

test('a new message about a project goes to its Comms tab; one to a number goes to the inbox', async () => {
  await withPage(async (page) => {
    await play(page, [{ type: 'comms_draft', draft: { to: '+12145550101', project_id: 'project_1', channel: 'sms', text: 'Hi' } }]);
    assert.deepEqual(await page.evaluate(() => visits.splice(0)), [{ project_id: 'project_1', tab: 'comms' }]);
    await page.evaluate(() => { box.open = ''; });
    await play(page, [{ type: 'comms_draft', draft: { to: '+12145550101', channel: 'sms', text: 'Hi' } }]);
    assert.deepEqual(await page.evaluate(() => visits), [{ app: 'portal.chat' }]);
  });
});

test('with a project window in front, its reply box is asked, not the portal behind it', async () => {
  await withPage(async (page) => {
    await openProject(page, 'project_1');
    await page.evaluate(() => { box.open = 'conv_1'; projectView.box.open = 'conv_1'; });
    await play(page, [reply]);
    assert.deepEqual(await page.evaluate(() => [projectView.box.text, box.text]), ['We can come Tuesday.', '']);
  });
});

test('nobody took it: the agent is told, and a person who went elsewhere is not pulled back', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { navigate.arrive = false; navigate.reason = 'interrupted'; });
    const out = await play(page, [reply]);
    assert.deepEqual(out.ok, [false]);
    assert.equal(out.visits.length, 1);
    assert.deepEqual(out.context, { comms_draft: 'not_placed', comms_draft_for: 'conv_1' });
  });
});

test('the calling panel opens with the person in it, in the project in front when it is theirs', async () => {
  const call = { type: 'comms_call_open', call: { project_id: 'project_1', customer_number: '+12145550101', customer_name: 'Ann' } };
  await withPage(async (page) => {
    let out = await play(page, [call]);
    assert.deepEqual(out.calls, [{ in: 'portal', input: call.call }]);
    assert.deepEqual(out.context, { comms_call: 'opened', comms_call_to: '+12145550101' });
    await openProject(page, 'project_1');
    out = await play(page, [call]);
    assert.equal(out.calls.length, 1, 'the portal panel stays as it was');
    assert.deepEqual(await page.evaluate(() => projectView.calls), [call.call]);
    assert.deepEqual((await play(page, [{ type: 'comms_call_open', call: {} }])).ok, [false]);
  });
});

test('no dialing in the page code: a call is only opened', () => {
  assert.doesNotMatch(FILES['/comms-renders.js'], /\.(dial|connect|startCall|placeCall|send)\(/);
});

test('in the assistant: a reply that carries a draft places it, offers it again, and keeps the words when it could not', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      let n = 0;
      const thread = () => ({ id: 'thread_1', title: 'T' });
      window.AssistantAPI = new Proxy({
        context: async () => ({ main_thread: thread(), threads: [thread()], agents: [], dashboard: [] }),
        thread: async () => ({ thread: thread(), messages: [] }),
        send: async (_org, _thread, body) => { sent.push(body); return { thread: thread(), user_message: { id: `u${++n}`, role: 'user', content: body.message }, assistant_message: { id: `a${n}`, role: 'assistant', content: 'It is in your reply box.', data: { renders: window.reply } } }; }
      }, { get: (target, key) => target[key] || (async () => ({})) });
    });
    for (const file of ['markdown', 'platform-assistant']) await page.addScriptTag({ url: `${ORIGIN}/${file}.js` });
    await page.evaluate(() => { window.__surface = PlatformAssistant.mountSurface(document.getElementById('host'), {}); });
    const ask = async (text, renders) => {
      await page.evaluate((renders) => { window.reply = renders; }, renders);
      const input = page.locator('textarea[data-fma=input]');
      await input.fill(text); await input.press('Enter');
      await page.waitForFunction((text) => sent.some((body) => body.message === text), text, { timeout: 10_000 });
    };
    await page.evaluate(() => { box.open = 'conv_1'; });
    await ask('Draft a reply', [reply]);
    await page.waitForFunction(() => box.text === 'We can come Tuesday.', null, { timeout: 10_000 });
    await page.evaluate(() => { box.text = ''; });
    await page.locator('[data-comms-render]').first().click();
    await page.waitForFunction(() => box.text === 'We can come Tuesday.', null, { timeout: 10_000 });
    await page.evaluate(() => { box.open = ''; navigate.arrive = false; navigate.reason = 'interrupted'; });
    await ask('Another one', [{ ...reply, draft: { ...reply.draft, text: 'Would Friday suit you?' } }]);
    await page.waitForFunction(() => /to copy:[\s\S]*Would Friday suit you\?/.test(document.querySelector('.fma-msgs').textContent), null, { timeout: 10_000 });
    assert.equal(await page.evaluate(() => sent[1].ui_context.comms_draft), 'placed');
    await ask('Thanks', []);
    assert.equal(await page.evaluate(() => sent[2].ui_context.comms_draft), 'not_placed');
  });
});
