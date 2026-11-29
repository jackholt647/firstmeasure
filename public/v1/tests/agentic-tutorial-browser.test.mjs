import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// The agentic tutorial (GP-326, docs/architecture/guided-experiences.md "Kinds and the runtime"): a tour told in the
// conversation already open on the page. Each step is a scripted assistant message with Next and End tour, its target
// is ringed with nothing dimmed, the person can ask between steps (the assistant is told the step), and with no
// conversation registered for the tab the same steps play as the overlay.
const read = (file) => readFile(new URL('../../' + file, import.meta.url), 'utf8');
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

async function tutorialPage(browser, { chat = true } = {}){
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://at.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await read(path.slice(1)) });
    return route.fulfill({ contentType: 'text/html', body: `<html><body style="margin:0;font:14px Arial"><div style="display:flex;height:800px">
      <aside id="chat" style="width:400px;height:800px;display:flex;flex-direction:column"></aside>
      <main style="flex:1;padding:20px"><button type="button" id="views">Views</button> <select id="range"><option>This month</option></select>
      <div id="cards" style="height:300px">Cards</div></main></div></body></html>` });
  });
  await page.goto('https://at.test/');
  await page.evaluate(() => {
    window.__APP = { userOrgId: 'o', userId: 'u' }; window.events = []; window.sent = []; window.progress = {};
    window.Portal = { navigation: { read: () => ({ tab: 'portal.stats' }) } };
    const text = (key, value) => ({ key, text: value });
    const step = (id, targets, extra = {}) => ({ id, targets, placement: 'auto', title: text(`gx_t_${id}`, `Step ${id}`), body: text(`gx_t_${id}_body`, `About ${id}.`), advance: 'next', wait_ms: 800, ...extra });
    window.tours = [{ id: 'stats.tab_tutorial', version: 1, kind: 'agentic_tutorial', scope: 'person', tab: 'portal.stats', title: text('gx_t_title', 'Stats tour'), replayable: true, variant: { id: 'tour' },
      triggers: [{ kind: 'manual' }], completion: { then: [] },
      steps: [step('intro', []), step('views', ['#views']), step('missing', ['#not-here'], { wait_ms: 100 }), step('range', ['#range']), step('try', ['#views'], { advance: 'click' })] }];
    window.fetch = async (url, options = {}) => {
      const path = String(url), body = options.body ? JSON.parse(options.body) : {};
      const id = decodeURIComponent(path.split('/experiences/')[1]?.split('/')[0] || '');
      if (path.endsWith('/events')) { events.push(`${body.type}:${body.step_id || ''}`); if (body.type === 'complete') progress[id] = { status: 'completed' }; if (body.type === 'dismiss') progress[id] = { status: 'dismissed' }; }
      const value = path.includes('/experiences?') ? { reveals: [], experiences: tours.map((entry) => ({ ...entry, progress: progress[entry.id] || null })) } : {};
      return new Response(JSON.stringify({ ok: true, ...value }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const thread = { id: 'thread_stats', subject_id: 'stats' };
    window.AssistantAPI = {
      context: async () => ({ main_thread: thread, threads: [thread], agents: [], dashboard: [] }),
      thread: async () => ({ thread, messages: [] }),
      agents: { list: async () => ({ agents: [] }) },
      send: async (org, threadId, body) => { sent.push(body); return { thread, assistant_message: { id: 'r' + sent.length, role: 'assistant', content: 'The views list holds every page of stats.' } }; }
    };
  });
  for (const file of ['libraries/window-manager/window-manager.js', 'libraries/doc-markdown/firstmate-markdown.js', 'libraries/platform-assistant/platform-assistant.js']) await page.addScriptTag({ content: await read(file) });
  await page.addScriptTag({ url: 'https://at.test/libraries/guided-experiences/guided-experiences.js' });
  await page.evaluate((chat) => {
    // As the Stats tab: the conversation beside the dashboard, told the step on screen while the tour plays.
    window.surface = PlatformAssistant.mountSurface(document.getElementById('chat'), { orgId: 'o', conversations: false,
      getContext: () => ({ surface: 'stats', ...(FirstMateGuides.tutorialNote() ? { tutorial: FirstMateGuides.tutorialNote() } : {}) }),
      loadContext: async () => ({ main_thread: { id: 'thread_stats' }, threads: [{ id: 'thread_stats' }], agents: [], dashboard: [] }) });
    if (chat) FirstMateGuides.registerChat('portal.stats', async () => { await surface.ready; return surface; });
  }, chat);
  return { page, errors };
}
const lastLine = (page) => page.evaluate(() => [...document.querySelectorAll('#chat .fma-msg.assistant')].at(-1)?.textContent?.trim() || '');
const choices = (page) => page.evaluate(() => [...document.querySelectorAll('#chat [data-fma-choice]')].map((el) => el.textContent.trim()));
const onLine = (page, words) => page.waitForFunction((words) => [...document.querySelectorAll('#chat .fma-msg.assistant')].at(-1)?.textContent?.includes(words), words);
const ringOn = (page, selector) => page.waitForFunction((selector) => {
  const ring = document.querySelector('.gx-at-ring'); const target = document.querySelector(selector);
  if (!ring || ring.hidden || !target) return false;
  const r = ring.getBoundingClientRect(), t = target.getBoundingClientRect();
  return Math.abs(r.left - (t.left - 5)) < 2 && Math.abs(r.top - (t.top - 5)) < 2 && Math.abs(r.width - (t.width + 10)) < 2;
}, selector);

test('each step is an assistant message with Next and End tour; its target is ringed and nothing is dimmed', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await tutorialPage(browser);
    const played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial'));
    await onLine(page, 'Step intro');
    assert.match(await lastLine(page), /Step intro\s*About intro\./);
    assert.deepEqual(await choices(page), ['Next', 'End tour']);
    assert.equal(await page.locator('.gx-ov, .gx-pop').count(), 0, 'no overlay, no dim, no popover');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'Step views');
    await ringOn(page, '#views');
    assert.deepEqual(await choices(page), ['Next', 'End tour'], 'only the newest line carries the buttons');
    // The page under the tour still takes clicks: nothing is blocked.
    assert.equal(await page.evaluate(() => document.elementFromPoint(...(() => { const r = document.querySelector('#cards').getBoundingClientRect(); return [r.left + 10, r.top + 10]; })())?.id), 'cards');

    // A question between steps goes to the real assistant, told the step on screen; the tour then asks to carry on.
    await page.fill('#chat textarea', 'What is a view?');
    await page.click('#chat [data-fma=send]');
    await onLine(page, 'Shall we carry on with the tour?');
    assert.match(await page.evaluate(() => sent[0].ui_context.tutorial), /Stats tour, step 2 of 5: Step views/);
    assert.deepEqual(await choices(page), ['Next', 'End tour']);
    await page.click('#chat [data-fma-choice=next]');
    // The step whose target is not on the page is passed.
    await onLine(page, 'Step range');
    await ringOn(page, '#range');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'Step try');
    assert.deepEqual(await choices(page), ['Got it'], 'the last step offers only Got it');
    // An advance: 'click' step goes on when its target is pressed.
    await page.click('#views');
    assert.equal((await played).status, 'completed');
    await page.waitForFunction(() => events.includes('complete:try'));
    assert.deepEqual(await page.evaluate(() => events.filter((entry) => !/^(exposure|start)/.test(entry))),
      ['step_view:intro', 'step_done:intro', 'step_view:views', 'question:views', 'step_done:views', 'step_skip:missing', 'step_view:range', 'step_done:range', 'step_view:try', 'step_done:try', 'complete:try']);
    assert.equal(await page.locator('.gx-at-ring').count(), 0, 'the ring goes with the tour');
    assert.deepEqual(await choices(page), [], 'and so do its buttons');
    assert.equal(await page.evaluate(() => FirstMateGuides.tutorialNote()), '');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('End tour dismisses it, and a message on the last step is the person trying it out', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await tutorialPage(browser);
    let played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial'));
    await onLine(page, 'Step intro');
    await page.click('#chat [data-fma-choice=end]');
    assert.equal((await played).status, 'dismissed');
    await page.waitForFunction(() => events.includes('dismiss:intro'));
    played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial', { replay: true }));
    for (const step of ['intro', 'views', 'range']) { await onLine(page, `Step ${step}`); await page.click('#chat [data-fma-choice=next]'); }
    await onLine(page, 'Step try');
    await page.fill('#chat textarea', 'Revenue by salesperson this quarter');
    await page.click('#chat [data-fma=send]');
    assert.equal((await played).status, 'completed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('with no conversation registered for its tab, the agentic tutorial plays as the overlay', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await tutorialPage(browser, { chat: false });
    page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial')).catch(() => {});
    await page.locator('.gx-pop h3', { hasText: 'Step intro' }).waitFor();
    assert.equal(await page.locator('#chat .fma-msg.assistant').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
