import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';

/* GP-515: the current-time line (.prs-now-line, a red line with a dot) is drawn only while its slot has a size. A
 * calendar rendered unseen (a hidden tab, the spare project frame, a minimized window) read every offset as 0 and left
 * a lone red dot on the 12 AM row; the line now waits and appears at the right time once the grid is laid out. */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const [platformUi, scheduling, view] = await Promise.all([lib('platform-ui/platform-ui.js'), lib('platform-scheduling/platform-scheduling.js'), lib('platform-schedule-view/platform-schedule-view.js')]);

for (const mode of ['day', '4day', 'week']) {
  test(`${mode}: a calendar drawn while hidden shows no stray dot, and the line lands on now once it is shown`, async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, timezoneId: 'UTC' });
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date('2026-10-21T10:30:00.000Z'));
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('http://localhost/**', (route) => route.fulfill({ body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><main><div id="cal" style="height:700px;display:none"></div></main></body></html>', contentType: 'text/html' }));
      await page.goto('http://localhost/');
      for (const content of [platformUi, scheduling, view]) await page.addScriptTag({ content });
      const hidden = await page.evaluate((mode) => {
        const host = document.querySelector('#cal');
        window.PlatformScheduleView.renderProjectRangeScheduler(host, { events: [], date: '2026-10-21T12:00:00.000Z', mode, allowCreate: true, allowEdit: true });
        return host.querySelectorAll('.prs-now-line').length;
      }, mode);
      assert.equal(hidden, 0, 'nothing is drawn while the grid has no size');
      const shown = await page.evaluate(async () => {
        const host = document.querySelector('#cal');
        host.style.display = '';
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const lines = [...host.querySelectorAll('.prs-now-line')];
        const slot = host.querySelector('.prs-slot[data-prs-date="2026-10-21"][data-prs-time="10:00"]');
        const line = lines[0]?.getBoundingClientRect(), cell = slot?.getBoundingClientRect();
        return { count: lines.length, line: line && { left: line.left, width: line.width, top: line.top }, cell: cell && { left: cell.left, width: cell.width, top: cell.top, height: cell.height } };
      });
      assert.deepEqual(errors, []);
      assert.equal(shown.count, 1, 'one line once the grid is shown');
      assert.ok(shown.cell, 'the 10 AM slot of today exists');
      assert.ok(shown.line.width > 0, 'the line spans the column');
      assert.ok(Math.abs(shown.line.left - shown.cell.left) < 1, 'in today\'s column');
      assert.ok(Math.abs(shown.line.width - shown.cell.width) < 1);
      const expectedTop = shown.cell.top + shown.cell.height / 2 - 1;
      assert.ok(Math.abs(shown.line.top - expectedTop) <= 2, `half way down the 10 AM row (${shown.line.top} vs ${expectedTop})`);
    } finally { await browser.close(); }
  });
}
