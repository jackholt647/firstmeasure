// GP-461: on a phone the project Checklists tab swipes between lists like Ops lists. The lists either side of the one
// on screen are drawn beside it as inert peeks; a sideways drag moves them with the finger (translate on the track),
// letting go past a quarter of the width or with a flick rolls on to the neighbour, and a short or upward drag does not.
// Runs the real app.js in Chromium at the reporter's phone width with Portal and CrewAPI stubbed, driven by CDP touches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

const checklist = (id, title) => ({
  id, title, audience: 'crew', kind: 'standard', signature_required: false, crew_signature: null, can_complete: true, can_edit: true,
  items: Array.from({ length: 12 }, (_, index) => ({ id: `${id}_${index}`, title: `${title} ${index + 1}`, item_type: 'todo', completed: false, metadata: {} })),
  assigned_user_ids: [], assigned_role_ids: [], assigned_resource_group_ids: [], customer_access: {}
});
const lists = ['Pickup', 'Completion checklist', 'Final walkthrough'].map((title, index) => checklist(`cl_${index}`, title));

async function mount(page) {
  await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0;height:100vh"><div data-fmcl-app style="height:100%"></div></body></html>');
  await page.evaluate((lists) => {
    window.Portal = { currentUser: { id: 'user_1', user_id: 'user_1' }, ui: { showToast: () => {} },
      util: { injectCSS: (id, css) => { const style = document.createElement('style'); style.id = id; style.textContent = css; document.head.append(style); } } };
    window.FirstMateEmbeddableApps = { registerApp: (definition) => { window.__app = definition; } };
    window.CrewAPI = { projects: { checklists: async () => ({ checklists: lists, deleted_checklists: [], permissions: {} }) } };
  }, lists);
  await page.addScriptTag({ content: app });
  await page.evaluate(() => { window.__app.mount({ orgId: 'org_1', projectId: 'project_1', root: document.querySelector('[data-fmcl-app]') }); });
  await page.waitForSelector('.fmcl-content [data-fmcl-list]');
}

const state = (page) => page.evaluate(() => ({
  active: document.querySelector('.fmcl-tab.active')?.dataset.fmclView,
  head: document.querySelector('.fmcl-head [data-fmcl-head-of]')?.dataset.fmclHeadOf,
  onScreen: document.querySelector('.fmcl-content [data-fmcl-list]')?.dataset.fmclList,
  before: document.querySelector('.fmcl-peek.before [data-fmcl-list]')?.dataset.fmclList || '',
  after: document.querySelector('.fmcl-peek.after [data-fmcl-list]')?.dataset.fmclList || '',
  peeksInert: [...document.querySelectorAll('.fmcl-peek')].every((peek) => peek.inert),
  translate: document.querySelector('.fmcl-swipe-track')?.style.translate || ''
}));

test('a phone swipes between checklists with the finger', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 }, hasTouch: true, isMobile: true });
    await mount(page);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const drag = async (from, to, { steps = 10, dy = 0, check } = {}) => {
      await touch('touchStart', from, 400);
      for (let step = 1; step <= steps; step += 1) {
        await touch('touchMove', from + (to - from) * step / steps, 400 + dy * step / steps);
        await page.waitForTimeout(20);
      }
      if (check) await check();
      await touch('touchEnd');
      await page.waitForTimeout(450);
    };

    let now = await state(page);
    assert.deepEqual([now.active, now.onScreen, now.before, now.after, now.peeksInert], ['cl_0', 'cl_0', '', 'cl_1', true]);
    const css = await page.evaluate(() => getComputedStyle(document.querySelector('.fmcl-content')).touchAction);
    assert.equal(css, 'pan-y', 'the list scroller keeps the sideways drag for the swipe');

    // With the list's title in the header, little sits above the list (GP-461).
    const gaps = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      return { underTitle: box('.fmcl-content .fmcl-card').top - box('.fmcl-head .fmcl-progress').bottom, aboveFirst: box('.fmcl-content .fmcl-check').top - box('.fmcl-content .fmcl-card').top };
    });
    assert.ok(gaps.underTitle <= 13, `the list starts close under the title (${gaps.underTitle})`);
    assert.ok(gaps.aboveFirst <= 19, `the first row starts close to the card's top (${gaps.aboveFirst})`);

    // Halfway across, the next list is on screen beside this one and the track follows the finger.
    await drag(380, 150, { check: async () => {
      const mid = await state(page);
      assert.match(mid.translate, /^-2\d\dpx/, `the track follows the finger (${mid.translate})`);
      const box = await page.evaluate(() => document.querySelector('.fmcl-peek.after').getBoundingClientRect().left);
      assert.ok(box > 150 && box < 433, `the next list peeks in (${box})`);
    } });
    now = await state(page);
    assert.deepEqual([now.active, now.head, now.onScreen, now.before, now.after, now.translate], ['cl_1', 'cl_1', 'cl_1', 'cl_0', 'cl_2', ''], 'swiped on to the next list');

    // A short slow drag rolls back; an upward drag is the list's scrolling.
    await drag(300, 260, { steps: 6 });
    assert.equal((await state(page)).onScreen, 'cl_1');
    await drag(200, 190, { dy: -200 });
    assert.equal((await state(page)).onScreen, 'cl_1');

    // Back to the first list, then past it: there is nothing before the first list.
    await drag(80, 320);
    assert.equal((await state(page)).onScreen, 'cl_0');
    await drag(80, 380);
    now = await state(page);
    assert.deepEqual([now.onScreen, now.translate], ['cl_0', '']);

    // A drag that starts on an item does not tick it.
    await drag(240, 60);
    now = await state(page);
    assert.equal(now.onScreen, 'cl_1');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.fmcl-content .fmcl-item.done, .fmcl-content .fmcl-check.checked').length), 0);

    // Tapping a tab in the strip still picks a list.
    await page.locator('[data-fmcl-view="cl_2"]').click();
    await page.waitForTimeout(450);
    assert.equal((await state(page)).onScreen, 'cl_2');
  } finally {
    await browser.close();
  }
});
