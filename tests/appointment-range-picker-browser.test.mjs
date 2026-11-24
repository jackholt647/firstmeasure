// GP-175: the multi-day range picker in the New appointment dialog (public/libraries/appointment-booking/availability.js)
// places a range with two clicks: the first places the start and hands over to End, the second places the end and hands
// back to Start. While End is chosen, a day before the start moves the start and End stays chosen. The Start and End
// buttons still pick an edge by hand. Run with CHROME_PATH set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(new URL('../public/libraries/appointment-booking/availability.js', import.meta.url), 'utf8');

test('two clicks place a start and an end; the edge buttons still choose by hand', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.clock.setFixedTime(new Date('2026-03-02T10:00:00'));
    await page.setContent('<div id="wrap"></div>');
    await page.addScriptTag({ content: SOURCE });
    await page.evaluate(async () => {
      const wrap = document.getElementById('wrap');
      wrap.innerHTML = window.FirstMateAvailability.rangeMarkup();
      window.durations = [];
      window.picker = window.FirstMateAvailability.mountRange(wrap, {
        date: '2026-03-10', days: 2,
        loadAvailability: async () => ({ slots: [{ available: true, start: 'x' }] }),
        onDurationChange: (days) => window.durations.push(days),
      });
      await window.picker.ready;
    });
    const state = () => page.evaluate(() => ({
      ...window.picker.value,
      field: document.querySelector('[data-range-field][aria-pressed=true]')?.dataset.rangeField,
    }));
    const click = async (date) => {
      await page.locator(`[data-range-date="${date}"]:not(:disabled)`).click();
      await page.waitForFunction(() => !document.querySelector('[data-range-date].pending'));
    };

    assert.equal((await state()).field, 'start');
    await click('2026-03-12');
    assert.deepEqual(await state(), { date: '2026-03-12', days: 2, field: 'end' }, 'a start hands over to End');
    await click('2026-03-16');
    assert.deepEqual(await state(), { date: '2026-03-12', days: 5, field: 'start' }, 'an end hands back to Start');

    await click('2026-03-20');
    assert.deepEqual(await state(), { date: '2026-03-20', days: 5, field: 'end' }, 'a third click starts a new range');
    await click('2026-03-18');
    assert.deepEqual(await state(), { date: '2026-03-18', days: 5, field: 'end' }, 'a day before the start moves the start while End stays chosen');
    await click('2026-03-18');
    assert.deepEqual(await state(), { date: '2026-03-18', days: 1, field: 'start' }, 'the start day as the end is one day');

    await page.click('[data-range-field="end"]');
    await page.waitForFunction(() => !document.querySelector('[data-range-date].pending'));
    assert.equal((await state()).field, 'end', 'End can be chosen by hand');
    await click('2026-03-19');
    assert.deepEqual(await state(), { date: '2026-03-18', days: 2, field: 'start' });
    await page.click('[data-range-field="end"]');
    await page.click('[data-range-field="start"]');
    assert.equal((await state()).field, 'start', 'Start can be chosen by hand');
    assert.deepEqual(await page.evaluate(() => window.durations), [5, 1, 2]);
  } finally {
    await browser.close();
  }
});
