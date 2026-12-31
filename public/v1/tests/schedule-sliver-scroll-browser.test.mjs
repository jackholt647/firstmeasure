import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';

/* GP-775: the calendar never scrolls sideways by a sliver. Two things did it: the hidden "open day" button standing past
 * the last day's edge, and a least width a few pixels over the room. Scrollbars are real here: headless Chrome hides them
 * by default, and the room one takes is part of the fault.
 * node --test tests/schedule-sliver-scroll-browser.test.mjs   (CHROME_PATH) */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const files = await Promise.all(['platform-ui/platform-ui.js', 'platform-scheduling/platform-scheduling.js', 'platform-schedule-view/platform-schedule-view.js'].map(lib));
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] }); });
after(async () => { await browser?.close(); });

for (const mode of ['day', '4day', 'week', 'month']) {
  test(`${mode}: at every width the calendar fits, or has a real distance to scroll`, async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 700 } });
    await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="cal" style="height:600px;display:flex;flex-direction:column"></div>' }));
    await page.goto('http://localhost/');
    for (const content of files) await page.addScriptTag({ content });
    const result = await page.evaluate(async (mode) => {
      const host = document.querySelector('#cal'), slivers = [];
      window.PlatformScheduleView.renderProjectRangeScheduler(host, { events: [], date: '2027-01-05T12:00:00', mode, allowCreate: true, allowEdit: true, onDayOpen: () => {}, daySky: (day, density) => `<span style="display:inline-flex;white-space:nowrap">${density === 'icon' ? '*' : '* 46° 14%'}</span>` });
      const surface = host.querySelector('.prs-surface');
      const bar = surface.offsetWidth - surface.clientWidth;
      for (let width = 1400; width >= 300; width -= 3) {
        host.style.width = `${width}px`;
        const over = surface.scrollWidth - surface.clientWidth;
        if (over > 0 && over < 60) slivers.push(`${width}:${over}`);
      }
      return { slivers, bar, buttons: host.querySelectorAll('.prs-day-open').length, sky: host.querySelectorAll('.prs-day-sky').length };
    }, mode);
    assert.ok(mode === 'month' || result.bar > 2, 'the scrollbar takes room, as it does for a person');
    assert.ok(result.buttons && result.sky, `the day headers carry their button and weather (${result.buttons}, ${result.sky})`);
    assert.deepEqual(result.slivers, []);
    await page.close();
  });
}
