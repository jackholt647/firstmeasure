import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';

/* GP-811: pointing at a day's weather keeps its rain in sight and opens its tooltip. The "open day" button that appears on
 * hover used to take its room from the weather, which wrapped the rain away and moved the tooltip's anchor.
 * node --test tests/schedule-day-open-hover-browser.test.mjs   (CHROME_PATH) */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const scripts = await Promise.all(['platform-ui/platform-ui.js', 'platform-scheduling/platform-scheduling.js', 'platform-schedule-view/platform-schedule-view.js'].map(lib));
const forecastCss = await lib('platform-weather/forecast.css');
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

for (const [mode, width] of [['week', 700], ['week', 1130], ['week', 1240], ['week', 1700], ['4day', 760], ['day', 700], ['month', 1240]]) {
  test(`${mode} at ${width}px: hovering a day moves nothing and its weather tooltip opens`, async () => {
    const page = await browser.newPage({ viewport: { width: 1800, height: 700 } });
    await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><body style="margin:0;font-family:Arial"><div id="cal" style="width:${width}px;height:600px;display:flex;flex-direction:column"></div>` }));
    await page.goto('http://localhost/');
    await page.addStyleTag({ content: forecastCss });
    for (const content of scripts) await page.addScriptTag({ content });
    await page.evaluate((mode) => {
      const glyph = '<span class="fmf-sky"><svg class="fmf-glyph" viewBox="0 0 24 24"></svg><i class="fmf-dot"></i></span>';
      window.PlatformUI?.initTooltips?.();
      window.PlatformScheduleView.renderProjectRangeScheduler(document.querySelector('#cal'), { events: [], date: '2027-01-06T12:00:00', mode, allowCreate: true, allowEdit: true, onDayOpen: () => {},
        daySky: (day, density) => `<div class="fmf fmf-day is-${density}" data-fm-tooltip="Rain 44%">${glyph}${density === 'icon' ? '' : '<span class="fmf-high">55°</span><span class="fmf-rain"><span class="fmf-fact is-wet"><i>o</i>44%</span></span>'}</div>` });
    }, mode);
    const day = page.locator(mode === 'month' ? '.prs-month-week > .prs-day' : '.prs-day-head').nth(mode === 'day' ? 0 : 3);
    const places = () => day.evaluate((node) => [...node.querySelectorAll('.prs-day-num,.prs-day-head-desktop,.prs-day-head-mobile,.fmf-day,.fmf-sky,.fmf-high,.fmf-rain')].map((one) => { const r = one.getBoundingClientRect(); return [one.className, r.x, r.y, r.width, r.height].join(' '); }));
    const chip = await day.locator('.fmf-day').boundingBox(), rest = await places();
    // Straight onto the weather from outside the calendar: the button appears while the tooltip is waiting to open.
    await page.mouse.move(1790, 690);
    await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2);
    await page.waitForSelector('#fmTooltip.visible', { timeout: 2000 });
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#fmTooltip').textContent(), 'Rain 44%');
    assert.deepEqual(await places(), rest);
    const button = day.locator('.prs-day-open');
    assert.equal(await button.evaluate((node) => getComputedStyle(node).opacity), '1');
    const inside = await button.evaluate((node) => { const r = node.getBoundingClientRect(), d = node.closest('.prs-day-head,.prs-day').getBoundingClientRect(); return r.left >= d.left && r.right <= d.right && r.top >= d.top && r.bottom <= d.bottom; });
    assert.ok(inside, 'the whole button is inside its day');
    // The button's face never stands on the words: beside them, or above their middle line.
    const clear = await button.evaluate((node) => { const b = node.getBoundingClientRect(); return [...node.parentElement.querySelectorAll('.prs-day-head-desktop,.prs-day-head-mobile,.fmf-high,.fmf-rain')].map((one) => one.getBoundingClientRect()).filter((r) => r.width).every((r) => b.left >= r.right - 1 || b.right <= r.left || b.bottom <= r.top + r.height / 2); });
    assert.ok(clear, 'the button covers none of the words');
    await page.close();
  });
}
