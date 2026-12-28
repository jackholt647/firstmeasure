// GP-11, GP-749: a project's Calls look like its Email and Texts: the calls on the left, the selected call's outcome,
// recording, transcript and notes on the right (comms/workspace.js mountCalls and mountCall). On a phone the list and the
// call take turns. Runs the real files in Chromium with the comms API stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { box, launch, open, overflows } from './helpers/comms-calls-page.mjs';

const CALLS = [
  { id: 'call_1', customer_name: 'Dana Reyes', customer_number: '+12065550101', business_number: '+12065550199', direction: 'inbound', mode: 'browser', state: 'ended', created_at: '2026-11-18T17:00:00Z', connected_at: '2026-11-18T17:00:05Z', ended_at: '2026-11-18T17:03:17Z', wrap_up_state: 'saved', result: { disposition: 'answered' }, notes: 'Wants an estimate for the back roof.', revision: 3 },
  { id: 'call_2', customer_name: 'Dana Reyes', customer_number: '+12065550101', business_number: '+12065550199', direction: 'outbound', mode: 'external', state: 'ended', created_at: '2026-11-17T15:00:00Z', wrap_up_state: 'needs_wrap_up', metadata: {}, revision: 1 },
];
const ANSWERS = {
  'GET calls': { calls: CALLS, next_cursor: '' }, 'GET calls/call_1': { call: CALLS[0] }, 'GET calls/call_2': { call: CALLS[1] },
  'GET calls/call_1/artifacts': { artifacts: [{ id: 'art_rec', kind: 'recording', state: 'ready', expires_at: '2027-01-01T00:00:00Z' }, { id: 'art_tx', kind: 'transcript', state: 'ready', data: { text: 'Hi, this is Dana about the roof.' } }] },
  'GET calls/call_2/artifacts': { artifacts: [] },
};
const mounted = async (browser, viewport) => {
  const opened = await open(browser, { viewport, answers: ANSWERS });
  await opened.page.evaluate(() => { window.handle = Portal.CommunicationsWorkspace.mount(document.getElementById('root'), { projectId: 'project_1' }); });
  await opened.page.waitForSelector('[data-project-calls] [data-act=select]');
  return opened;
};

test('a project\'s Calls are a list, and the selected call opens beside it', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await mounted(browser);
    const rows = page.locator('[data-call-list] [data-act=select]');
    assert.equal(await rows.count(), 2);
    assert.match(await rows.nth(1).innerText(), /Needs outcome/);

    await rows.first().click();
    await page.waitForSelector('[data-call-detail] .fmcv-transcript');
    await page.waitForTimeout(350);
    const list = await box(page, '[data-call-list]'), pane = await box(page, '[data-call-detail]');
    assert.ok(pane.x > list.x + list.w - 1, 'list and call side by side');
    const detail = await page.locator('[data-call-detail]').innerText();
    for (const text of ['Dana Reyes', 'Answered', '3:12', 'Hi, this is Dana about the roof.']) assert.ok(detail.includes(text), `detail shows ${text}`);
    assert.equal(await page.locator('[data-call-detail] [data-notes]').inputValue(), 'Wants an estimate for the back roof.');
    assert.match(await page.locator('[data-call-detail] audio').getAttribute('src'), /calls\/call_1\/artifacts\/art_rec\/media$/);
    assert.equal(await page.locator('[data-call-list] [aria-current=true]').count(), 1);
    assert.ok(await page.evaluate(() => sent.some((r) => r.path === 'conversation-workflow')), 'an inbound call is marked read');

    // A list refresh keeps the open call's pane (a playing recording is not interrupted).
    await page.evaluate(() => { document.querySelector('[data-call-detail] audio').dataset.mark = '1'; return window.handle.refresh(); });
    assert.equal(await page.locator('[data-call-detail] audio[data-mark]').count(), 1);

    await rows.nth(1).click();
    await page.waitForSelector('[data-call-detail] [data-act=outcome]');
    await page.locator('[data-call-detail] [data-act=call-back]').click();
    assert.deepEqual(await page.evaluate(() => window.opened), [{ project_id: 'project_1', customer_name: 'Dana Reyes', customer_number: '+12065550101', contact_id: '' }]);
    await page.evaluate(() => window.handle.destroy());
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a phone the call takes the width, and Close brings the list back', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await mounted(browser, { width: 390, height: 844 });
    await page.locator('[data-act=select]').first().click();
    await page.waitForSelector('[data-call-detail] .fmcv-transcript');
    await page.waitForTimeout(350);
    const pane = await box(page, '[data-call-detail]');
    assert.ok(pane.x < 2 && pane.w >= 380, 'the call takes the width');
    assert.equal(await overflows(page), false, 'nothing overflows sideways');
    await page.locator('[data-call-detail] [data-act=close]').click();
    await page.waitForFunction(() => !document.querySelector('[data-one]'));
    assert.ok(await page.evaluate(() => document.elementFromPoint(100, 90).closest('[data-call-list]')), 'back to the list');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
