import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';

/* GP-411 (docs/architecture/incremental-refresh.md): the shared calendar drawn again in the same view with new data
 * patches its chips by event id. Only a changed chip is new; the scroll surface, focus and every other chip stay, and a
 * kept chip answers once, with the new data. Source guard: tests/schedule-view-incremental-refresh.test.mjs. */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const [platformUi, scheduling, view] = await Promise.all([lib('platform-ui/platform-ui.js'), lib('platform-scheduling/platform-scheduling.js'), lib('platform-schedule-view/platform-schedule-view.js')]);
const ev = (id, title, start, end, extra = {}) => ({ id, project_id: `p_${id}`, project_title: `${id} St`, title, type_id: 'project_work', status: 'scheduled', start_at: start, end_at: end, all_day: false, schedule_granularity: 'time', resource_refs: [], ...extra });
const EVENTS = [
  ev('roof', 'Roof replacement', '2026-10-20T08:00:00.000Z', '2026-10-20T12:00:00.000Z'),
  ev('gutters', 'Gutters', '2026-10-21T13:00:00.000Z', '2026-10-21T15:00:00.000Z'),
  ev('paint', 'Paint', '2026-10-22T09:00:00.000Z', '2026-10-22T11:00:00.000Z'),
  ev('siding', 'Siding', '2026-10-19T00:00:00.000Z', '2026-10-22T00:00:00.000Z', { all_day: true, schedule_granularity: 'date' }),
  ev('inspect', 'Inspection', '2026-10-23T10:00:00.000Z', '2026-10-23T11:00:00.000Z')
];

for (const kind of ['week', 'month', 'gantt']) {
  test(`${kind}: a moved event replaces only its own chip and kept chips answer with the new data`, async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, timezoneId: 'UTC' })).newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('http://localhost/**', (route) => route.fulfill({ body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><main><div id="cal" style="height:700px"></div></main></body></html>', contentType: 'text/html' }));
      await page.goto('http://localhost/');
      for (const content of [platformUi, scheduling, view]) await page.addScriptTag({ content });
      const result = await page.evaluate(({ kind, events }) => {
        const host = document.querySelector('#cal');
        const clicks = [];
        const draw = (list) => {
          const options = { events: list, date: '2026-10-21T12:00:00.000Z', allowCreate: true, allowEdit: true, initialScrollMinute: 420, onEventClick: (item) => clicks.push(`${item.id}:${item.title}`) };
          if (kind === 'gantt') window.PlatformScheduleView.renderGanttScheduler(host, { ...options, pxPerDay: 90 });
          else window.PlatformScheduleView.renderProjectRangeScheduler(host, { ...options, mode: kind });
        };
        const chipSelector = kind === 'gantt' ? '[data-psv-gantt-bar]' : '.prs-work-chip[data-prs-event-id]';
        const idOf = (node) => node.dataset.psvGanttBar || node.dataset.prsEventId;
        const find = (id) => [...host.querySelectorAll(chipSelector)].find((node) => idOf(node) === id);
        draw(events);
        const scroller = host.querySelector(kind === 'gantt' ? '.psv-gantt-scroll' : '.prs-surface');
        scroller.scrollTop = Math.min(120, scroller.scrollHeight - scroller.clientHeight);
        if (kind === 'gantt') scroller.scrollLeft = 200;
        const scrolled = [scroller.scrollTop, scroller.scrollLeft];
        const drawn = new Set(host.querySelectorAll(chipSelector));
        find('paint').focus();
        draw(events);
        const keptOnSameData = [...drawn].every((node) => node.isConnected);
        const moved = events.map((event) => event.id === 'gutters'
          ? { ...event, start_at: kind === 'gantt' ? '2026-10-22T13:00:00.000Z' : '2026-10-21T14:00:00.000Z', end_at: kind === 'gantt' ? '2026-10-22T15:00:00.000Z' : '2026-10-21T16:00:00.000Z' }
          : event.id === 'roof' ? { ...event, title: 'Roof (renamed)' } : event);
        draw(moved);
        const fresh = [...new Set([...host.querySelectorAll(chipSelector)].filter((node) => !drawn.has(node)).map(idOf))].sort();
        const roof = find('roof');
        roof.click();
        const after = host.querySelector(kind === 'gantt' ? '.psv-gantt-scroll' : '.prs-surface');
        return { keptOnSameData, fresh, sameSurface: after === scroller, scrolled, scroll: [after.scrollTop, after.scrollLeft], focused: document.activeElement === find('paint'), roofKept: drawn.has(roof), roofText: roof.textContent.includes('Roof (renamed)'), clicks };
      }, { kind, events: EVENTS });
      assert.deepEqual(errors, []);
      assert.equal(result.keptOnSameData, true, 'the same data touches no chip');
      // A week or month chip of a moved event is drawn again (its range is part of it); a Timeline bar moves in place.
      assert.deepEqual(result.fresh, kind === 'gantt' ? [] : ['gutters'], 'only the moved event is new');
      assert.equal(result.sameSurface, true, 'the scroll surface is kept');
      assert.deepEqual(result.scroll, result.scrolled, 'and so is its scroll');
      assert.equal(result.focused, true, 'focus stays on the chip it was on');
      assert.equal(result.roofKept, true);
      assert.equal(result.roofText, true, 'a kept chip shows the new title');
      assert.deepEqual(result.clicks, ['roof:Roof (renamed)'], 'a kept chip answers once, with the new data');
    } finally { await browser.close(); }
  });
}
