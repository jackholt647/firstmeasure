// GP-185: the Advanced section of the desktop New appointment dialog (public/libraries/appointment-booking/configuration.js)
// shows its chevron right beside the word, and opens and closes with a height and fade instead of jumping. A re-render
// keeps the open state without replaying the animation. Run with CHROME_PATH set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SOURCE = readFileSync(new URL('../public/libraries/appointment-booking/configuration.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../public/libraries/appointment-booking/booking.css', import.meta.url), 'utf8');

async function mounted(browser, { reducedMotion = 'no-preference' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion });
  await page.route('https://booking.test/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/configuration.js')) return route.fulfill({ contentType: 'text/javascript', body: SOURCE });
    if (url.pathname.endsWith('/booking.css')) return route.fulfill({ contentType: 'text/css', body: CSS });
    return route.fulfill({ contentType: 'text/html', body: '<div id="host" style="width:880px"></div>' });
  });
  await page.goto('https://booking.test/');
  await page.evaluate(() => {
    window.PlatformAPI = { appointments: { catalog: async () => ({
      catalog: { departments: [], presets: [{ id: 'p1', label: 'Sales', configuration: { title: 'Sales' } }] },
      resources: [], department_context: null, company_office: null, can_manage: false, revision: 1, unstaffed: [],
    }) } };
  });
  await page.addScriptTag({ url: '/libraries/appointment-booking/configuration.js' });
  await page.evaluate(() => window.FirstMateAppointmentConfiguration.mount(document.getElementById('host'), { orgId: 'org' }));
  await page.waitForSelector('[data-advanced]>summary');
  await page.waitForFunction(() => document.getElementById('fm-appointment-style')?.sheet);
  return page;
}

const bodyHeight = (page) => page.evaluate(() => {
  const details = document.querySelector('[data-advanced]');
  return details.open ? details.querySelector('.fm-ap-advanced-body').getBoundingClientRect().height : 0;
});

test('the chevron sits beside the word Advanced', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await mounted(browser);
    const gap = await page.evaluate(() => {
      const summary = document.querySelector('[data-advanced]>summary');
      const word = summary.querySelector('span:not(.fm-ap-chevron)').getBoundingClientRect();
      const chevron = summary.querySelector('.fm-ap-chevron').getBoundingClientRect();
      return { between: chevron.left - word.right, summary: summary.getBoundingClientRect().width, host: document.getElementById('host').getBoundingClientRect().width };
    });
    assert.ok(gap.between >= 0 && gap.between <= 12, `chevron ${gap.between}px after the word`);
    assert.ok(gap.summary < gap.host / 4, 'the summary is as wide as its content, not the whole row');
  } finally { await browser.close(); }
});

test('Advanced opens and closes with an animated height; a second click mid-way reverses', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await mounted(browser);
    const summary = page.locator('[data-advanced]>summary');
    await summary.click();
    await page.waitForTimeout(60);
    const opening = await bodyHeight(page);
    await page.waitForTimeout(400);
    const full = await bodyHeight(page);
    assert.ok(full > 40, `opened body is ${full}px`);
    assert.ok(opening > 0 && opening < full, `mid-opening height ${opening}px of ${full}px`);
    assert.equal(await page.evaluate(() => document.querySelector('.fm-ap-advanced-body').getAnimations().length), 0, 'no animation left behind');

    await summary.click();
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => document.querySelector('[data-advanced]').open), true, 'still open while closing');
    const closing = await bodyHeight(page);
    assert.ok(closing > 0 && closing < full, `mid-closing height ${closing}px of ${full}px`);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.querySelector('[data-advanced]').open), false, 'closed after the animation');

    await summary.click();
    await page.waitForTimeout(60);
    await summary.click();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.querySelector('[data-advanced]').open), false, 'open then close mid-way ends closed');
  } finally { await browser.close(); }
});

test('a re-render keeps Advanced open without replaying the animation', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await mounted(browser);
    await page.locator('[data-advanced]>summary').click();
    await page.waitForTimeout(400);
    await page.locator('[data-delivery]').evaluate((input) => { input.checked = !input.checked; input.dispatchEvent(new Event('change')); });
    const after = await page.evaluate(() => {
      const details = document.querySelector('[data-advanced]');
      return { open: details.open, animations: details.querySelector('.fm-ap-advanced-body').getAnimations().length };
    });
    assert.deepEqual(after, { open: true, animations: 0 });
  } finally { await browser.close(); }
});

test('with reduced motion Advanced opens at once', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await mounted(browser, { reducedMotion: 'reduce' });
    await page.locator('[data-advanced]>summary').click();
    const state = await page.evaluate(() => {
      const details = document.querySelector('[data-advanced]');
      return { open: details.open, animations: details.querySelector('.fm-ap-advanced-body').getAnimations().length };
    });
    assert.deepEqual(state, { open: true, animations: 0 });
  } finally { await browser.close(); }
});
