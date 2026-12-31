import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';

/* GP-785: a calendar drawn again shows what changed as movement, both ways: a moved event glides, a new one fades in, one
 * that went leaves a fading copy; and a phone's bottom tray follows the finger. docs/architecture/schedule-views.md. */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const [ui, scheduling, view, header] = await Promise.all(['platform-ui/platform-ui.js', 'platform-scheduling/platform-scheduling.js', 'platform-schedule-view/platform-schedule-view.js', 'platform-schedule-view/schedule-header.js'].map(lib));
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

const visit = (id, day, hour) => ({ id, project_id: id, title: id, type_id: 'project_work', status: 'scheduled', start_at: `2026-10-${day}T${hour}:00:00.000Z`, end_at: `2026-10-${day}T${Number(hour) + 2}:00:00.000Z`, all_day: false, schedule_granularity: 'time', resource_refs: [] });
async function calendar(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, timezoneId: 'UTC', ...options });
  const page = await context.newPage();
  await page.route('http://localhost/', (route) => route.fulfill({ contentType: 'text/html', body: '<body style="margin:0"><div id="cal" style="height:680px"></div></body>' }));
  await page.goto('http://localhost/');
  for (const content of [ui, scheduling, header, view]) await page.addScriptTag({ content });
  await page.evaluate(() => {
    window.draw = (events) => window.PlatformScheduleView.renderProjectRangeScheduler(document.querySelector('#cal'), { mode: 'week', date: '2026-10-20T12:00:00.000Z', events, allowCreate: false, allowEdit: true });
    // What is moving right now: the event, or a copy that is leaving.
    window.moving = () => document.getAnimations().map((run) => run.effect?.target).filter((node) => node?.closest?.('#cal')).map((node) => (node.closest('.prs-event-leaving') ? 'leaving' : node.closest('[data-prs-event-id]')?.dataset.prsEventId || '')).filter(Boolean);
  });
  return page;
}

test('a moved event glides, a new one arrives, one that went leaves, and nothing else moves', async () => {
  const page = await calendar();
  const [a, b, c] = [visit('stays', 19, '09'), visit('moves', 20, '09'), visit('goes', 21, '09')];
  await page.evaluate((events) => window.draw(events), [a, b, c]);
  await page.waitForTimeout(600);
  const now = await page.evaluate(async (events) => { window.draw(events); await Promise.resolve(); return window.moving(); }, [a, visit('moves', 22, '13'), visit('comes', 23, '09')]);
  assert.deepEqual([...new Set(now)].sort(), ['comes', 'leaving', 'moves']);
  await page.waitForFunction(() => !window.moving().length && !document.querySelector('.prs-event-leaving'));
  assert.equal(await page.locator('[data-prs-event-id="goes"]').count(), 0);
  // The same again: nothing changed, nothing moves.
  assert.deepEqual(await page.evaluate(async (events) => { window.draw(events); await Promise.resolve(); return window.moving(); }, [a, visit('moves', 22, '13'), visit('comes', 23, '09')]), []);
});

test('nothing moves with reduced motion', async () => {
  const page = await calendar({ reducedMotion: 'reduce' });
  await page.evaluate((events) => window.draw(events), [visit('moves', 20, '09'), visit('goes', 21, '09')]);
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(async (events) => { window.draw(events); await Promise.resolve(); return window.moving(); }, [visit('moves', 22, '13')]), []);
  assert.equal(await page.locator('.prs-event-leaving').count(), 0);
});

test('a phone sheet follows the finger: a little springs back, far closes it, a scrolled list scrolls', async () => {
  const page = await calendar({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', window.PlatformScheduleHeader.sheetHtml({ closeAttrs: 'data-close', body: '<div class="long" style="height:1400px">x</div>' }));
    document.querySelector('[data-close]').addEventListener('click', () => { window.closes = (window.closes || 0) + 1; document.querySelector('.psh-sheet-backdrop').classList.add('closing'); });
  });
  await page.waitForTimeout(400);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 120, y }] });
  const top = () => page.evaluate(() => Math.round(document.querySelector('.psh-sheet').getBoundingClientRect().top));
  const pull = async (from, by, ms) => { await send('touchStart', from); for (let i = 1; i <= 8; i += 1) { await send('touchMove', from + (by * i) / 8); await page.waitForTimeout(ms); } };
  const open = await top();
  await pull(open + 30, 60, 40);
  assert.ok(Math.abs(await top() - open - 52) <= 3, `the sheet is under the finger: ${await top() - open}`);
  await page.waitForTimeout(80);
  await send('touchMove', open + 90);
  await send('touchEnd');
  await page.waitForTimeout(500);
  assert.equal(await top(), open);
  assert.equal(await page.evaluate(() => window.closes || 0), 0);
  // A list that is scrolled moves itself.
  await page.evaluate(() => { document.querySelector('.psh-sheet-body').scrollTop = 300; });
  await pull(open + 120, 200, 16); await send('touchEnd');
  assert.equal(await top(), open);
  await page.evaluate(() => { document.querySelector('.psh-sheet-body').scrollTop = 0; });
  await page.waitForTimeout(300);
  await pull(open + 30, 260, 16); await send('touchEnd');
  assert.equal(await page.evaluate(() => window.closes), 1);
});
