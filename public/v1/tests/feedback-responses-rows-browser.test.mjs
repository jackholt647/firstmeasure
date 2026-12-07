import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { demoFeedbackRequests } from './fixtures/demo-feedback-requests.mjs';

// The Feedback app's Responses rows with the demo company's seeded feedback: who and which project, stars, the
// comment, channel and status chips, when; low ratings need follow-up; a tap opens the request's timeline. Tidy at
// desktop width, in a narrow middle column beside a panel, and on a phone. Run with tsx (the fixture plans the demo
// history). FEEDBACK_SHOTS=<folder> saves screenshots.
const SETTINGS = {
  survey: { scale: 5, question: 'How did we do?' },
  review: { mode: 'threshold', threshold: 4, destinations: [{ id: 'google', label: 'Google', url: 'https://g.page/r/x', icon: 'fab fa-google' }] },
  channels: { sms: true, email: true, portal: true }, messages: {}, delivery: { trigger: 'project_completed' }
};
const shots = process.env.FEEDBACK_SHOTS || '';
const LAYOUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 900 }, page: '<main style="padding:20px 28px"></main>' },
  { name: 'narrow-column', viewport: { width: 1280, height: 900 }, page: '<div style="display:flex;height:100vh"><aside style="flex:0 0 360px;background:#f4f6f9;border-right:1px solid #e4e7ec"></aside><main style="flex:0 0 470px;padding:16px;overflow:auto"></main><div style="flex:1;background:#fafbfc"></div></div>' },
  { name: 'phone', viewport: { width: 390, height: 844 }, mobile: true, page: '<main style="padding:12px"></main>' }
];

test('Responses rows read well with the demo feedback at desktop, in a narrow column and on a phone', async () => {
  const data = demoFeedbackRequests();
  assert.ok(data.requests.length >= 40, `${data.requests.length} requests`);
  const source = await readFile(new URL('../../libraries/apps/settings/feedback.js', import.meta.url), 'utf8');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    if (shots) await mkdir(shots, { recursive: true });
    for (const layout of LAYOUTS) {
      const page = await browser.newPage({ viewport: layout.viewport, isMobile: !!layout.mobile, deviceScaleFactor: layout.mobile ? 2 : 1 });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><style>body{margin:0;font:14px -apple-system,Segoe UI,Arial,sans-serif;color:#101828}</style></head><body>${layout.page}</body></html>`, { waitUntil: 'load' }).catch(() => null);
      await page.evaluate(({ settings, data }) => {
        window.PlatformAPI = { request: async (path) => path.endsWith('/requests') ? data : { settings, revision: 1 } };
      }, { settings: SETTINGS, data });
      await page.addScriptTag({ content: source });
      await page.evaluate(async () => {
        const host = document.createElement('div');
        document.querySelector('main').replaceChildren(host);
        window.FirstMateFeedbackSettings.mount(host, { orgId: 'org-demo', initialView: 'responses' });
        for (let i = 0; i < 200 && !host.querySelector('.fb-row'); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.equal(await page.locator('.fb-row').count(), data.requests.length, `${layout.name}: a row per request`);
      const low = data.requests.filter((r) => r.rating > 0 && r.rating < 4).length;
      assert.equal(await page.locator('.fb-row.attention').count(), low, `${layout.name}: low ratings need follow-up`);
      assert.equal(await page.locator('.fb-row.attention .fb-rchip.alert').count(), low);
      assert.ok(await page.locator('.fb-row .fb-rchip .fa-comment-sms').count() > 0 && await page.locator('.fb-row .fb-rchip .fa-envelope').count() > 0, 'channel chips');
      assert.ok(await page.locator('.fb-row .fb-rchip.review').count() > 0, 'review link chips');
      assert.ok(await page.locator('.fb-row-waiting').count() > 0, 'unanswered requests say where they stand');
      const overflow = await page.evaluate(() => [...document.querySelectorAll('.fb-row')].filter((row) => row.scrollWidth > row.clientWidth + 1).length);
      assert.equal(overflow, 0, `${layout.name}: no row overflows`);
      assert.equal(await page.evaluate(() => document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth), 0, `${layout.name}: nothing scrolls sideways`);
      // The name and the project never wrap into each other: one line each at most.
      const tall = await page.evaluate(() => [...document.querySelectorAll('.fb-row-name')].filter((el) => el.getBoundingClientRect().height > 26).length);
      assert.equal(tall, 0);
      if (shots) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${shots}/responses-${layout.name}.png`, fullPage: layout.name !== 'narrow-column' });
      }
      // A tap opens the timeline; another closes it.
      const firstRated = page.locator('.fb-row:not(.waiting)').first();
      const id = await firstRated.getAttribute('data-fb-response');
      await firstRated.click();
      const opened = page.locator(`[data-fb-response="${id}"]`);
      assert.equal(await opened.getAttribute('aria-expanded'), 'true');
      assert.ok(await opened.locator('.fb-row-timeline li').count() >= 2, 'sent, opened, rated');
      if (shots && layout.name !== 'desktop') await opened.screenshot({ path: `${shots}/responses-${layout.name}-timeline.png` });
      await opened.click();
      assert.equal(await page.locator(`[data-fb-response="${id}"] .fb-row-timeline`).count(), 0);
      // The Needs attention filter keeps only them.
      await page.locator('[data-fb-filter="attention"]').click();
      assert.equal(await page.locator('.fb-row').count(), low);
      assert.equal(await page.locator('.fb-row:not(.attention)').count(), 0);
      if (shots && layout.name === 'desktop') {
        await page.locator('.fb-row').first().click();
        await page.screenshot({ path: `${shots}/responses-desktop-attention.png`, fullPage: true });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
