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

async function tutorialPage(browser, { chat = true, greeting = '' } = {}){
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  // The conversation's own opening (surface.intro) is typed in over time: its test keeps the motion.
  if (!greeting) await page.emulateMedia({ reducedMotion: 'reduce' });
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
  await page.evaluate((greeting) => {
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
      thread: async () => ({ thread, messages: greeting ? [{ id: 'greeting', role: 'assistant', content: greeting }] : [] }),
      agents: { list: async () => ({ agents: [] }) },
      // As the assistant: "go back" moves the tour (tutorial_go); anything else is answered, pointing at the views.
      send: async (org, threadId, body) => { sent.push(body); const back = /back/i.test(body.message);
        return { thread, assistant_message: { id: 'r' + sent.length, role: 'assistant', content: back ? 'Sure.' : 'The views list holds every page of stats.',
          data: { renders: back ? [{ type: 'tutorial_go', step_id: 'intro' }] : [] } } }; }
    };
  }, greeting);
  for (const file of ['libraries/window-manager/window-manager.js', 'libraries/doc-markdown/firstmate-markdown.js', 'libraries/platform-assistant/platform-assistant.js']) await page.addScriptTag({ content: await read(file) });
  await page.addScriptTag({ url: 'https://at.test/libraries/guided-experiences/guided-experiences.js' });
  await page.evaluate(({ chat, greeting }) => {
    // As the Stats tab: the conversation beside the dashboard; the tour adds itself to what each turn carries.
    window.surface = PlatformAssistant.mountSurface(document.getElementById('chat'), { orgId: 'o', conversations: false, intro: !!greeting,
      getContext: () => ({ surface: 'stats' }),
      loadContext: async () => ({ main_thread: { id: 'thread_stats' }, threads: [{ id: 'thread_stats' }], agents: [], dashboard: [] }) });
    if (chat) FirstMateGuides.registerChat('portal.stats', async () => { await surface.ready; return surface; });
  }, { chat, greeting });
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

test('each step is just its text from the assistant with Next and End tour; its target is ringed and nothing is dimmed', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await tutorialPage(browser);
    const played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial'));
    await onLine(page, 'About intro.');
    assert.equal(await lastLine(page), 'About intro.', 'the step text, no title');
    assert.equal(await page.locator('#chat .fma-msg.assistant strong, #chat .fma-msg.assistant h1, #chat .fma-msg.assistant h2').count(), 0);
    assert.deepEqual(await choices(page), ['Next', 'End tour']);
    assert.equal(await page.locator('.gx-ov, .gx-pop').count(), 0, 'no overlay, no dim, no popover');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'About views.');
    await ringOn(page, '#views');
    assert.deepEqual(await choices(page), ['Next', 'End tour'], 'only the newest line carries the buttons');
    // The page under the tour still takes clicks: nothing is blocked.
    assert.equal(await page.evaluate(() => document.elementFromPoint(...(() => { const r = document.querySelector('#cards').getBoundingClientRect(); return [r.left + 10, r.top + 10]; })())?.id), 'cards');

    // It is the assistant: a question goes to it with the whole tour in ui_context, and the buttons move under its answer.
    await page.fill('#chat textarea', 'What is a view?');
    await page.click('#chat [data-fma=send]');
    await onLine(page, 'The views list holds every page of stats.');
    const tour = await page.evaluate(() => sent[0].ui_context.tutorial);
    assert.equal(tour.id, 'stats.tab_tutorial');
    assert.equal(tour.step, 'views');
    assert.deepEqual(tour.steps.map((step) => [step.id, step.target || '']), [['intro', ''], ['views', '#views'], ['missing', '#not-here'], ['range', '#range'], ['try', '#views']]);
    assert.equal(tour.steps[1].text, 'About views.');
    await page.waitForFunction(() => [...document.querySelectorAll('#chat .fma-msg.assistant')].at(-1)?.nextElementSibling?.matches?.('.fma-choices'));
    assert.deepEqual(await choices(page), ['Next', 'End tour'], 'one set of buttons, under the answer');
    // The ring makes way while the assistant points at something else.
    await page.evaluate(() => dispatchEvent(new CustomEvent('fm:navigator:spotlight')));
    await page.waitForFunction(() => document.querySelector('.gx-at-ring')?.hidden === true);
    // The navigator holds tours while it points (FirstMateGuides.defer): the assistant's own tour plays on.
    await page.evaluate(() => { const hold = FirstMateGuides.defer(); hold.release(); });
    await page.waitForTimeout(300);
    assert.deepEqual(await choices(page), ['Next', 'End tour'], 'still playing after the assistant pointed');

    // "Go back" moves the tour (tutorial_go in the reply): that step shows again.
    await page.fill('#chat textarea', 'Go back to the start');
    await page.click('#chat [data-fma=send]');
    await onLine(page, 'About intro.');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'About views.');
    await ringOn(page, '#views');
    await page.click('#chat [data-fma-choice=next]');
    // The step whose target is not on the page is passed.
    await onLine(page, 'About range.');
    await ringOn(page, '#range');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'About try.');
    assert.deepEqual(await choices(page), ['Got it'], 'the last step offers only Got it');
    // An advance: 'click' step goes on when its target is pressed.
    await page.click('#views');
    assert.equal((await played).status, 'completed');
    await page.waitForFunction(() => events.includes('complete:try'));
    assert.deepEqual(await page.evaluate(() => events.filter((entry) => !/^(exposure|start)/.test(entry))),
      ['step_view:intro', 'step_done:intro', 'step_view:views', 'question:views', 'question:views', 'back:views', 'step_view:intro', 'step_done:intro', 'step_view:views', 'step_done:views',
        'step_skip:missing', 'step_view:range', 'step_done:range', 'step_view:try', 'step_done:try', 'complete:try']);
    assert.equal(await page.locator('.gx-at-ring').count(), 0, 'the ring goes with the tour');
    assert.deepEqual(await choices(page), [], 'and so do its buttons');
    // After the tour the conversation carries no tour.
    await page.fill('#chat textarea', 'Thanks');
    await page.click('#chat [data-fma=send]');
    await page.waitForFunction(() => sent.length === 3);
    assert.equal(await page.evaluate(() => sent[2].ui_context.tutorial), undefined);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('End tour dismisses it, and a message on the last step is the person trying it out', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await tutorialPage(browser);
    let played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial'));
    await onLine(page, 'About intro.');
    await page.click('#chat [data-fma-choice=end]');
    assert.equal((await played).status, 'dismissed');
    await page.waitForFunction(() => events.includes('dismiss:intro'));
    played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial', { replay: true }));
    for (const step of ['intro', 'views', 'range']) { await onLine(page, `About ${step}.`); await page.click('#chat [data-fma-choice=next]'); }
    await onLine(page, 'About try.');
    await page.fill('#chat textarea', 'Revenue by salesperson this quarter');
    await page.click('#chat [data-fma=send]');
    assert.equal((await played).status, 'completed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the conversation\'s own opening question waits until the tour ends (GP-351)', async () => {
  const browser = await launch();
  try {
    const greeting = 'Which stat would you like to see?';
    const { page, errors } = await tutorialPage(browser, { greeting });
    // As the Stats tour: the first step rings the whole dashboard, which runs to the page's right and bottom edges.
    await page.evaluate(() => { tours[0].steps[0].targets = ['main']; });
    const played = page.evaluate(() => FirstMateGuides.play('stats.tab_tutorial'));
    const lines = () => page.evaluate(() => [...document.querySelectorAll('#chat .fma-msg.assistant')].map((el) => el.textContent.trim()));
    await onLine(page, 'About intro.');
    await page.waitForFunction(() => { const ring = document.querySelector('.gx-at-ring'); return ring && !ring.hidden && ring.getBoundingClientRect().width > 100; });
    const ring = await page.evaluate(() => { const r = document.querySelector('.gx-at-ring').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect();
      return { right: r.right, bottom: r.bottom, left: r.left, mainLeft: m.left, w: innerWidth, h: innerHeight }; });
    assert.ok(ring.right <= ring.w - 12 + 1 && ring.bottom <= ring.h - 12 + 1, `the ring and its glow stay on screen: ${JSON.stringify(ring)}`);
    assert.ok(Math.abs(ring.left - (ring.mainLeft - 5)) < 2, 'and still hugs the side that has room');
    await page.click('#chat [data-fma-choice=next]');
    await onLine(page, 'About views.');
    // Long past when the opening would have been typed in (half a second, then about a second of typing).
    await page.waitForTimeout(2200);
    assert.equal((await lines()).some((line) => line.includes(greeting)), false, 'the question is held while the tour plays');
    await page.click('#chat [data-fma-choice=end]');
    assert.equal((await played).status, 'dismissed');
    await onLine(page, greeting);
    const shown = await lines();
    assert.ok(shown.findIndex((line) => line.includes(greeting)) > shown.findIndex((line) => line.includes('About views.')), 'and asked after it');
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
