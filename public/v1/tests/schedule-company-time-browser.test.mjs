import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';

/* A job at 7 AM in the company's zone is drawn, read and moved at 7 AM on a computer in another one
 * (platform-scheduling/company-time.js), once the server has said which zone that is. */
const lib = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');
const scripts = await Promise.all(['platform-scheduling/company-time.js', 'platform-scheduling/platform-scheduling.js', 'platform-schedule-view/platform-schedule-view.js'].map(lib));
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(time_zone, device = 'America/Los_Angeles') {
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 900 }, timezoneId: device })).newPage();
  await page.route('http://localhost/**', (route) => route.fulfill({ body: '<!doctype html><html><body style="margin:0"><main id="app"></main></body></html>', contentType: 'text/html' }));
  await page.goto('http://localhost/');
  await page.evaluate((zone) => {
    window.__APP = { userOrgId: 'org_1' };
    window.PlatformAPI = { request: async () => ({ ok: true, authenticated: true, membership: { organization_id: 'org_1' }, time_zone: zone }) };
  }, time_zone);
  for (const content of scripts) await page.addScriptTag({ content });
  await page.evaluate(async () => {
    await window.FirstMateCompanyTime.ready();
    window.PlatformScheduleView.renderProjectRangeScheduler(document.querySelector('#app'), {
      mode: 'week', date: '2026-12-17T17:00:00.000Z', allowCreate: false, allowEdit: true, project: { id: 'oak' }, dayStartHour: 0, dayEndHour: 24,
      events: [{ id: 'job', project_id: 'oak', title: 'Roof', type_id: 'project_work', status: 'scheduled', start_at: '2026-12-17T12:00:00.000Z', end_at: '2026-12-17T15:00:00.000Z' }]
    });
  });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/zone-${device.replace('/', '-')}-${(time_zone || 'none').replace('/', '-')}.png` });
  return page.evaluate(() => {
    const card = document.querySelector('[data-prs-event-id="job"]').getBoundingClientRect();
    const label = [...document.querySelectorAll('.prs-time-label')].map((n) => ({ text: n.textContent.trim(), top: n.getBoundingClientRect().top })).sort((a, b) => Math.abs(a.top - card.top) - Math.abs(b.top - card.top))[0];
    const S = window.PlatformScheduling;
    return { at: label.text, zone: document.querySelector('.prs-time-zone').textContent, hour: S.eventStart({ start_at: '2026-12-17T12:00:00.000Z' }).getHours(),
      kept: JSON.parse(localStorage.getItem('fm_company_time_zone_v1')).zone };
  });
}

test('an Eastern company seen from a Pacific computer: 7 AM is 7 AM, and the calendar says EST', async () => {
  assert.deepEqual(await open('America/New_York'), { at: '7 AM', zone: 'EST', hour: 7, kept: 'America/New_York' });
});
test('a company with no zone, or a computer already in it, stays on the device clock with no label', async () => {
  assert.deepEqual(await open(''), { at: '4 AM', zone: '', hour: 4, kept: '' });
  assert.deepEqual(await open('America/New_York', 'America/New_York'), { at: '7 AM', zone: '', hour: 7, kept: 'America/New_York' });
});
