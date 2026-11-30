// Edit mode in a real browser (docs/architecture/edit-mode.md, "Tests"), against the registration contract alone: a
// fake slot library, a slot in a same-origin frame and a fake flow player (tests/helpers/edit-mode-fixture.mjs), with
// the edit-mode API faked in memory by the shared operations. Desktop and phone widths.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startFixture } from './helpers/edit-mode-fixture.mjs';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let browser, fixture;
before(async () => { fixture = await startFixture(); browser = await chromium.launch({ executablePath: CHROME, headless: true }); });
after(async () => { await browser?.close(); await fixture?.close(); });

const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function open(width = 1200, height = 800) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 640, isMobile: width < 640 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let navigations = 0;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations += 1; });
  await page.goto(`${fixture.url}/fixture.html`);
  await page.waitForFunction(() => window.__ready && window.FirstMateEditables?.version);
  return { page, context, errors, navigations: () => navigations };
}
const on = async (page) => { await page.keyboard.press('Control+Shift+E'); await page.waitForFunction(() => !!window.FirstMateEditMode && document.querySelector('.fm-em-bar button')); await frames(page); };
const state = () => fetch(`${fixture.url}/__test/state`).then((r) => r.json());
const labels = (page, slot = '#slot-actions') => page.$$eval(`${slot} [data-fm-slot-item]`, (els) => els.map((el) => `${el.getAttribute('data-fm-slot-item')}|${el.textContent.trim()}${el.classList.contains('is-hidden') ? '(hidden)' : ''}`));
const center = async (page, selector) => { const box = await (await page.$(selector)).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const select = (page, target, id) => page.evaluate(([t, i]) => window.FirstMateEditMode.select(t, i), [target, id]);
const SLOT = 'slot:project.header.actions';

test('desktop: on without reload, slots stop working, popup edits, drag, keyboard, add with a new flow, publish, history, revert', async () => {
  const { page, context, errors, navigations } = await open();
  try {
    const before = navigations();
    await on(page);
    assert.equal(navigations(), before, 'switching on never reloads');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('fm-edit-mode')), '1', 'remembered for the tab');

    // Slot buttons stop working; the rest of the page works.
    await page.click('#slot-actions [data-fm-slot-item="close"]');
    assert.deepEqual(await page.evaluate(() => window.FirstMateEditMode.state().selected), { target: SLOT, id: 'close', open: '' }, 'a click selects the button');
    await page.click('#other');
    assert.deepEqual(await page.evaluate(() => [window.__clicks, window.__otherClicks]), [[], 1]);
    assert.equal(await page.evaluate(() => window.FirstMateEditMode.state().selected), null, 'a click elsewhere drops the selection');

    // Hover: the slot's dashed outline and chip, the button's outline, and the popup after 150 ms.
    const archive = await center(page, '#slot-actions [data-fm-slot-item="archive"]');
    await page.mouse.move(archive.x, archive.y);
    await page.waitForSelector('.fm-em-slot.fm-em-hot');
    await page.waitForSelector('.fm-em-item.fm-em-hover');
    await page.waitForFunction(() => !document.querySelector('.fm-em-popup').hidden);
    assert.match(await page.textContent('.fm-em-chip'), /Project header buttons/);

    // Rename, emphasis, icon, hide and show, through the popup.
    await page.click('.fm-em-popup [data-em-open="label"]');
    await page.fill('.fm-em-popup [data-em-label]', 'Archive job');
    await page.click('.fm-em-popup [data-em-open="emphasis"]');
    await page.click('.fm-em-popup [data-em-emphasis="quiet"]');
    await page.click('.fm-em-popup [data-em-open="icon"]');
    await page.fill('.fm-em-popup [data-em-icon-search]', 'truck');
    await page.click('.fm-em-popup [data-em-icon="fa-truck"]');
    await select(page, SLOT, 'share'); await frames(page);
    await page.click('.fm-em-popup [data-em-hide]');
    assert.deepEqual(await labels(page), ['close|Close out', 'archive|Archive job', 'share|Share(hidden)', 'settings|Settings'], 'hidden buttons are drawn faded in edit mode');
    await frames(page);
    await page.click('.fm-em-popup [data-em-hide]');
    assert.deepEqual(await labels(page), ['close|Close out', 'archive|Archive job', 'share|Share', 'settings|Settings']);
    assert.equal(await page.$eval('#slot-actions [data-fm-slot-item="archive"]', (el) => el.className), 'tb quiet');
    await page.waitForFunction(() => document.querySelector('.fm-em-count').textContent.includes('5 changes'));
    await page.waitForTimeout(700);
    assert.equal((await state()).draft.ops.length, 5, 'the draft is saved on the server 500 ms after a change');

    // Drag reorder, and Esc puts it back.
    await page.keyboard.press('Escape');
    const close = await center(page, '#slot-actions [data-fm-slot-item="close"]');
    const share = await center(page, '#slot-actions [data-fm-slot-item="share"]');
    await page.mouse.move(close.x, close.y); await page.mouse.down();
    await page.mouse.move(close.x + 20, close.y, { steps: 3 }); await page.mouse.move(share.x + 30, share.y, { steps: 5 });
    await page.waitForSelector('.fm-em-drag:not([hidden])');
    await page.keyboard.press('Escape'); await page.mouse.up();
    assert.deepEqual((await labels(page)).map((l) => l.split('|')[0]), ['close', 'archive', 'share', 'settings'], 'Esc while dragging puts it back');
    await page.mouse.move(close.x, close.y); await page.mouse.down();
    await page.mouse.move(close.x + 20, close.y, { steps: 3 }); await page.mouse.move(share.x + 30, share.y, { steps: 5 }); await page.mouse.up();
    await frames(page);
    assert.deepEqual((await labels(page)).map((l) => l.split('|')[0]), ['archive', 'share', 'close', 'settings'], 'dropped after Share; Settings stays last');
    assert.equal(await page.evaluate(() => window.__clicks.length), 0, 'a drag never clicks the button');
    await page.waitForFunction(() => /Close out moved to position 3 of 3/.test(document.querySelector('.fm-em-live').textContent), null, { timeout: 2000 });

    // Keyboard: Alt+← moves the selected button, announced.
    await select(page, SLOT, 'close');
    await page.keyboard.press('Alt+ArrowLeft'); await frames(page);
    assert.deepEqual((await labels(page)).map((l) => l.split('|')[0]), ['archive', 'close', 'share', 'settings']);
    await page.waitForFunction(() => /position 2 of 3/.test(document.querySelector('.fm-em-live').textContent));

    // Undo and redo step through the draft.
    const count = await page.evaluate(() => window.FirstMateEditMode.state().draft.ops.length);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z'); await frames(page);
    assert.deepEqual((await labels(page)).map((l) => l.split('|')[0]), ['archive', 'share', 'close', 'settings']);
    await page.keyboard.press('Control+Shift+z'); await frames(page);
    assert.equal(await page.evaluate(() => window.FirstMateEditMode.state().draft.ops.length), count);

    // Add a button that starts a new flow: ghost +, + New flow named as typed, the flow editor opens.
    await page.mouse.move(archive.x, archive.y);
    await page.click('.fm-em-add[data-em-add="slot:project.header.actions"]');
    await page.waitForSelector('.fm-em-popup [data-em-newflow-name]');
    await page.fill('.fm-em-popup [data-em-newflow-name]', 'Ops Closeout');
    await page.click('.fm-em-popup [data-em-create-flow]');
    await page.waitForFunction(() => window.__openedFlow);
    await frames(page);
    const added = (await labels(page)).find((l) => l.includes('Ops Closeout'));
    assert.ok(added, 'the new button takes the flow name');
    const addedId = added.split('|')[0];
    assert.deepEqual((await labels(page)).at(-1), 'settings|Settings', 'added before Settings');
    assert.match(addedId, /^org:/, "an organization's button id, as the slot library keeps it");
    // Try: a flow button plays its flow in preview (nothing saved); another button asks its slot.
    await select(page, SLOT, addedId); await frames(page);
    await page.click('.fm-em-popup [data-em-open="more"]');
    await page.click('.fm-em-popup [data-em-try]');
    await page.waitForFunction(() => window.__previewedFlow);
    assert.equal(await page.evaluate(() => window.__previewedFlow), await page.evaluate(() => window.__openedFlow));
    await page.click('.fm-em-try [data-em-try-close]');
    await select(page, SLOT, 'share'); await frames(page);
    await page.click('.fm-em-popup [data-em-open="more"]');
    await page.click('.fm-em-popup [data-em-try]');
    assert.deepEqual(await page.evaluate(() => window.__clicks), ['try:project.header.actions:share']);

    // Publish: refused while the flow is not published, then "Publish the flow too".
    await page.keyboard.press('Escape');
    await page.click('.fm-em-bar [data-em-publish]');
    await page.fill('.fm-em-bar [data-em-note]', 'Ops buttons');
    await page.click('.fm-em-bar [data-em-confirm-publish]');
    await page.waitForSelector('.fm-em-bar [data-em-publish-flow]');
    await page.click('.fm-em-bar [data-em-publish-flow]');
    await page.waitForFunction(() => window.FirstMateEditMode.state().draft.ops.length === 0);
    const published = await state();
    assert.equal(published.changesets[0].note, 'Ops buttons');
    assert.equal(published.published[SLOT].value.added[0].action.flow_id, published.changesets[0].targets[0].after.added[0].action.flow_id);
    await page.waitForFunction(() => /changes published/.test(document.querySelector('.fm-em-live').textContent));

    // History and revert (a new changeset).
    await page.click('.fm-em-bar [data-em-menu]');
    await page.click('.fm-em-bar [data-em-history-open]');
    await page.waitForSelector('.fm-em-bar [data-em-revert]');
    await page.click('.fm-em-bar [data-em-revert]');
    await page.waitForFunction(() => /Reverted/.test(document.querySelector('.fm-em-notice')?.textContent || ''));
    const reverted = await state();
    assert.equal(reverted.changesets.length, 2);
    assert.equal(reverted.changesets[0].reverts, reverted.changesets[1].id);
    assert.equal(reverted.published[SLOT].value, null);

    // Off: the page shows the published state and slot buttons work again.
    await page.click('.fm-em-bar [data-em-exit]');
    await page.waitForFunction(() => !document.querySelector('.fm-em'));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('fm-edit-mode')), null);
    await page.click('#slot-actions [data-fm-slot-item="close"]');
    assert.ok((await page.evaluate(() => window.__clicks)).includes('project.header.actions:close'));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: refresh keeps the draft, preview, discard, the dev tray, frames, flow parameters and a conflict', async () => {
  const { page, context, errors } = await open();
  try {
    await on(page);
    await select(page, SLOT, 'close'); await frames(page);
    await page.click('.fm-em-popup [data-em-open="label"]');
    await page.fill('.fm-em-popup [data-em-label]', 'Ops Closeout');
    await page.waitForTimeout(700);

    // Refresh: still in edit mode, same draft.
    await page.reload();
    await page.waitForFunction(() => window.__ready && window.FirstMateEditMode);
    await page.waitForFunction(() => document.querySelector('#slot-actions [data-fm-slot-item="close"]').textContent.includes('Ops Closeout'));

    // Preview: outlines go, buttons work with the draft; Esc comes back.
    await page.click('.fm-em-bar [data-em-preview]');
    await frames(page);
    assert.equal(await page.$$eval('.fm-em-slot', (els) => els.length), 0);
    await page.click('#slot-actions [data-fm-slot-item="close"]');
    assert.deepEqual(await page.evaluate(() => window.__clicks), ['project.header.actions:close']);
    await page.keyboard.press('Escape'); await frames(page);
    assert.ok(await page.$$eval('.fm-em-slot', (els) => els.length) > 0);

    // The dev tray (a data-fmr-ignore modal dialog) opens above edit mode, which stops intercepting.
    await page.evaluate(() => { const d = document.createElement('dialog'); d.setAttribute('data-fmr-ignore', ''); d.id = 'tray'; d.textContent = 'tray'; document.documentElement.append(d); d.showModal(); });
    await frames(page);
    assert.equal(await page.evaluate(() => document.querySelector('.fm-em').classList.contains('fm-em-paused')), true);
    await page.evaluate(() => document.getElementById('tray').close()); await frames(page);
    assert.equal(await page.evaluate(() => document.querySelector('.fm-em').classList.contains('fm-em-paused')), false);

    // A same-origin frame's slot: outlined in the top page's layer and selected by a click inside the frame.
    const frame = page.frame({ url: /frame\.html/ });
    await frame.waitForFunction(() => window.__ready);
    await frame.click('[data-fm-slot-item="filter"]');
    assert.deepEqual(await page.evaluate(() => window.FirstMateEditMode.state().selected), { target: 'slot:frame.toolbar', id: 'filter', open: '' });
    assert.deepEqual(await frame.evaluate(() => window.__clicks), [], "the frame's buttons stop working too");
    await page.click('.fm-em-popup [data-em-open="label"]');
    await page.fill('.fm-em-popup [data-em-label]', 'Filters');
    await frame.waitForFunction(() => document.querySelector('[data-fm-slot-item="filter"]').textContent.includes('Filters'), null, { timeout: 3000 });

    // The flow parameter bar: every style redraws the same run at the same step with the same answers.
    await page.keyboard.press('Escape');
    await page.click('#flow-next');
    await page.fill('#flow-answer', 'Jack');
    for (const style of ['panel', 'sheet', 'cards']) {
      await page.click(`.fm-em-flowbar .fm-em-seg[data-em-param="style"][data-em-value='"${style}"']`); await frames(page);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('.flow-frame').className.split(' ')[1], document.querySelector('.flow-title').textContent, document.querySelector('#flow-answer').value]), [`style-${style}`, 'Step 3', 'Jack']);
    }
    await page.focus(`.fm-em-flowbar .fm-em-seg[data-em-param="style"][data-em-value='"cards"']`);
    await page.keyboard.press('ArrowRight'); await frames(page);
    assert.match(await page.$eval('.flow-frame', (el) => el.className), /style-panel/, 'arrow keys step through the styles');
    await page.keyboard.press('ArrowLeft'); await frames(page);
    assert.match(await page.$eval('.flow-frame', (el) => el.className), /style-cards/);
    // The parameters are in named menus: Steps and Window (and More for the rest), each opening right under its trigger.
    assert.deepEqual(await page.$$eval('.fm-em-flowbar [data-em-more]', (els) => els.map((el) => el.textContent.trim())), ['Steps', 'Window', 'More']);
    await page.click('.fm-em-flowbar [data-em-more="window"]'); await frames(page);
    const placed = await page.evaluate(() => { const t = document.querySelector('.fm-em-flowbar [data-em-more="window"]').getBoundingClientRect(); const m = document.querySelector('.fm-em-flowbar .fm-em-more').getBoundingClientRect(); return { dx: m.left - t.left, dy: m.top - t.bottom, inside: m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight }; });
    assert.ok(Math.abs(placed.dx) <= 1 && placed.dy >= 0 && placed.dy <= 10 && placed.inside, `the menu sits under its trigger, inside the window (${JSON.stringify(placed)})`);
    assert.equal(await page.$$eval('.fm-em-flowbar select[data-em-param]', (els) => els.length), 0, 'small fixed sets are segmented, never dropdowns');
    await page.click(`.fm-em-flowbar .fm-em-more .fm-em-seg[data-em-param="size"][data-em-value='"l"']`); await frames(page);
    assert.match(await page.$eval('.flow-frame', (el) => el.className), /size-l/, 'Size is segmented in Window');
    // GP-332: a size type takes a custom width and height in px or %, with limits under Min and max.
    await page.click('.fm-em-flowbar .fm-em-more [data-em-size-custom="size"]'); await frames(page);
    assert.deepEqual(await page.evaluate(() => window.__flowPresentation().size), { width: '1080px' }, 'Custom starts from a width');
    await page.fill('.fm-em-flowbar .fm-em-more [data-em-size-part="width"]', '80%');
    await page.fill('.fm-em-flowbar .fm-em-more [data-em-size-part="height"]', '700');
    await page.press('.fm-em-flowbar .fm-em-more [data-em-size-part="height"]', 'Enter'); await frames(page);
    assert.deepEqual(await page.evaluate(() => window.__flowPresentation().size), { width: '80%', height: '700px' }, 'percent and pixels, a bare number is pixels');
    await page.click('.fm-em-flowbar .fm-em-more [data-em-size-adv]'); await frames(page);
    await page.fill('.fm-em-flowbar .fm-em-more [data-em-size-part="max_width"]', '1400px');
    await page.press('.fm-em-flowbar .fm-em-more [data-em-size-part="max_width"]', 'Enter'); await frames(page);
    assert.deepEqual(await page.evaluate(() => window.__flowPresentation().size), { width: '80%', height: '700px', max_width: '1400px' }, 'a limit under Min and max');
    await page.fill('.fm-em-flowbar .fm-em-more [data-em-size-part="width"]', '20 parsecs');
    await page.press('.fm-em-flowbar .fm-em-more [data-em-size-part="width"]', 'Enter'); await frames(page);
    assert.equal(await page.$eval('.fm-em-flowbar .fm-em-more [data-em-size-part="width"]', (el) => el.getAttribute('aria-invalid')), 'true', 'a length it cannot use is refused, not saved');
    assert.equal(await page.evaluate(() => window.__flowPresentation().size.width), '80%');
    await page.click(`.fm-em-flowbar .fm-em-more .fm-em-seg[data-em-param="size"][data-em-value='"l"']`); await frames(page);
    assert.match(await page.$eval('.flow-frame', (el) => el.className), /size-l/, 'a fixed size again');
    await page.click('.fm-em-flowbar [data-em-more="steps"]'); await frames(page);
    assert.equal(await page.$$eval('.fm-em-flowbar .fm-em-more', (els) => els.length), 1, 'one menu open at a time');
    // GP-332: a press outside the open menu closes it (on the page, here the flow itself); Escape closes it too.
    const outsideMenu = async () => { const box = await page.$eval('.flow-frame', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 6, y: r.bottom - 6 }; }); await page.mouse.click(box.x, box.y); await frames(page); };
    await page.click('.fm-em-flowbar .fm-em-more .fm-em-flabel'); await frames(page);
    assert.equal(await page.$$eval('.fm-em-flowbar .fm-em-more', (els) => els.length), 1, 'a press inside the menu keeps it open');
    await outsideMenu();
    assert.equal(await page.$$eval('.fm-em-flowbar .fm-em-more', (els) => els.length), 0, 'a press outside the menu closes it');
    await page.click('.fm-em-flowbar [data-em-more="steps"]'); await frames(page);
    await page.keyboard.press('Escape'); await frames(page);
    assert.equal(await page.$$eval('.fm-em-flowbar .fm-em-more', (els) => els.length), 0, 'Escape closes it');
    assert.ok(await page.evaluate(() => !!window.FirstMateEditMode), 'Escape closed the menu, not edit mode');
    await page.click('.fm-em-flowbar [data-em-more="steps"]'); await frames(page);
    await page.check('.fm-em-flowbar .fm-em-more [data-em-param="progress"]'); await frames(page);
    assert.equal(await page.$eval('.flow-frame', (el) => el.dataset.progress), 'true', 'the step controls are under Steps');
    // No "As the preset": the markers show the value the preset gives; one change marks the preset edited; picking
    // the preset again sets every control back to it.
    assert.deepEqual(await page.$$eval('.fm-em-flowbar .fm-em-more .fm-em-seg[data-em-param="markers"]', (els) => els.map((el) => el.textContent + (el.classList.contains('fm-em-on') ? '*' : ''))), ['Letters*', 'Numbers', 'None']);
    // Preset labels are the style's own (its declaration and the flows catalog), never one of edit mode's keys.
    assert.deepEqual(await page.$$eval('.fm-em-flowbar [data-em-preset]', (els) => els.map((el) => el.textContent.trim())), ['Checklist', 'Sheet']);
    await page.click(`.fm-em-flowbar .fm-em-seg[data-em-param="markers"][data-em-value='"none"']`); await frames(page);
    assert.equal(await page.$eval('.flow-frame', (el) => el.dataset.markers), 'none');
    await page.waitForSelector('.fm-em-flowbar .fm-em-edited');
    const stepsReset = () => page.$eval('.fm-em-flowbar .fm-em-more [data-em-group-reset="steps"]', (el) => el.disabled);
    assert.equal(await stepsReset(), false, 'Steps has a value of its own: its reset is on');
    await page.click('.fm-em-flowbar .fm-em-more [data-em-group-reset="steps"]'); await frames(page);
    assert.equal(await page.$eval('.flow-frame', (el) => el.dataset.markers), 'letters', 'Reset to preset sets Steps back to the preset');
    assert.equal(await stepsReset(), true);
    assert.equal(await page.$('.fm-em-flowbar .fm-em-edited'), null, 'no longer edited');
    await page.click(`.fm-em-flowbar .fm-em-seg[data-em-param="markers"][data-em-value='"none"']`); await frames(page);
    await page.click('.fm-em-flowbar [data-em-preset="wizard"]'); await frames(page);
    assert.equal(await page.$eval('.flow-frame', (el) => el.dataset.markers), 'numbers', 'a preset sets every control');
    assert.equal(await page.$$eval('.fm-em-flowbar .fm-em-edited', (els) => els.length), 0);
    const flowOps = await page.evaluate(() => window.FirstMateEditMode.state().draft.ops.filter((op) => op.target === 'flow:flow_closeout').map((op) => [op.op, op.path.join('.')]));
    assert.deepEqual(flowOps.slice(-2), [['set', 'params.preset'], ['unset', 'params.markers']], 'stored as the preset plus nothing of its own: what it always meant');
    await page.click('.fm-em-flowbar [data-em-preset="closeout"]'); await frames(page);
    await page.selectOption('.fm-em-flowbar select[data-em-for]', 'flows:workflow');
    await page.click(`.fm-em-flowbar .fm-em-seg[data-em-param="steps"][data-em-value='"rail"']`); await frames(page);
    assert.ok(await page.evaluate(() => window.FirstMateEditMode.state().draft.ops.some((op) => op.target === 'flows:workflow' && op.path.join('.') === 'params.steps')));
    await page.selectOption('.fm-em-flowbar select[data-em-for]', 'flow:flow_closeout');
    await page.click('.fm-em-flowbar [data-em-reset]'); await frames(page);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('.flow-frame').className, document.querySelector('.flow-frame').dataset.steps]), ['flow-frame style-cards size-m', 'rail'], "↺ drops this flow's own values; the kind's stay");
    assert.deepEqual(await page.evaluate(() => [window.__flowRun.step, window.__flowRun.answers.name]), [3, 'Jack']);

    // A conflict: someone publishes the same label; the editor finds it before Publish, Keep theirs, then publish.
    await page.waitForTimeout(700);
    const other = await fetch(`${fixture.url}/__test/publish-as-other`, { method: 'POST', body: JSON.stringify({ ops: [
      { id: 'b1', target: SLOT, op: 'set', path: ['changes', 'close', 'label'], value: 'Closeout' },
      { id: 'b2', target: SLOT, op: 'set', path: ['changes', 'share', 'hidden'], value: true }
    ] }) }).then((r) => r.json());
    await page.evaluate((changeset) => {
      window.__published[changeset.targets[0].target] = { value: changeset.targets[0].after, revision: changeset.targets[0].revision_after };
      for (const fn of window.__realtime) fn({ topic: 'ui_overlays.changed', payload: { changeset_id: changeset.id, by: 'Ben', destination: 'organization', targets: [{ target: changeset.targets[0].target, label: 'Project header buttons', revision: changeset.targets[0].revision_after }] } });
    }, other.changeset);
    await page.waitForSelector('.fm-em-bar [data-em-keep="theirs"]');
    assert.match(await page.textContent('.fm-em-notice'), /Ben published Project header buttons/);
    assert.match(await page.textContent('.fm-em-panel'), /they set "Closeout", yours is "Ops Closeout"/);
    await page.click('.fm-em-bar [data-em-keep="theirs"]');
    await page.waitForFunction(() => window.FirstMateEditMode.state().draft.ops.length === 0);
    const after = await state();
    assert.deepEqual(after.published[SLOT].value.changes.close, { label: 'Closeout' }, 'theirs kept');
    assert.equal(after.published[SLOT].value.changes.share.hidden, true, 'their other change stays');
    assert.equal(after.published['flows:workflow'].value.params.steps, 'rail', 'my other changes published');

    // A flow opening closes the selected button's popup instead of leaving it over the flow.
    await select(page, SLOT, 'archive'); await frames(page);
    await page.waitForFunction(() => !document.querySelector('.fm-em-popup').hidden);
    await page.evaluate(() => { const el = document.body.appendChild(document.createElement('div')); el.id = 'second-flow'; window.FirstMateEditables.register(el, { kind: 'flow', target: 'flow:flow_second', label: ['x', 'Second'], describe: () => ({ kind: 'flow', flow_id: 'flow_second', flow_kind: 'workflow', presentation: {}, parameters: [] }), preview: () => {} }); });
    await frames(page);
    assert.equal(await page.evaluate(() => [window.FirstMateEditMode.state().selected, document.querySelector('.fm-em-popup').hidden].join('|')), '|true');
    await page.evaluate(() => document.getElementById('second-flow').remove());

    // Discard drops the whole draft.
    await select(page, SLOT, 'archive'); await frames(page);
    await page.click('.fm-em-popup [data-em-hide]');
    page.once('dialog', (dialog) => dialog.accept());
    await page.keyboard.press('Escape');
    await page.click('.fm-em-bar [data-em-menu]');
    await page.click('.fm-em-bar [data-em-discard]');
    await page.waitForFunction(() => window.FirstMateEditMode.state().draft.ops.length === 0);
    assert.ok(!(await labels(page)).includes('archive|Archive(hidden)'));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: only what the page shows is outlined; an empty slot is a small drop zone; tooltips are edited, the page tooltips stay quiet', async () => {
  const { page, context, errors } = await open();
  try {
    await on(page);
    // The page's own tooltips are quiet while editing: the platform tooltip is hidden and a native title set aside.
    assert.equal(await page.$eval('#fmTooltip', (el) => getComputedStyle(el).display), 'none');
    const archive = await center(page, '#slot-actions [data-fm-slot-item="archive"]');
    await page.mouse.move(archive.x, archive.y); await frames(page);
    assert.equal(await page.$eval('#slot-actions [data-fm-slot-item="archive"]', (el) => el.getAttribute('title')), null, 'no native tooltip while editing');

    // A compact toolbar: icon buttons named by their tooltips; Tooltip edits the item's tooltip.
    await select(page, SLOT, 'archive'); await frames(page);
    const toolbar = await (await page.$('.fm-em-popup')).boundingBox();
    assert.ok(toolbar.height <= 40 && toolbar.width <= 340, `one compact row (${Math.round(toolbar.width)}x${Math.round(toolbar.height)})`);
    assert.equal(await page.$eval('.fm-em-popup [data-em-open="label"]', (el) => el.getAttribute('aria-label')), 'Label');
    const chip = await (await page.$('.fm-em-chip')).boundingBox();
    assert.ok(toolbar.y + toolbar.height <= chip.y + 1, 'the toolbar sits above the slot label, not over it');
    await page.click('.fm-em-popup [data-em-open="tooltip"]');
    assert.equal(await page.inputValue('.fm-em-popup [data-em-tooltip]'), 'Archive this project');
    await page.fill('.fm-em-popup [data-em-tooltip]', 'Put this project away');
    await page.waitForFunction(() => window.FirstMateEditMode.state().draft.ops.some((op) => op.path.join('.') === 'changes.archive.tooltip' && op.value === 'Put this project away'));
    await page.fill('.fm-em-popup [data-em-tooltip]', '');
    await page.waitForFunction(() => window.FirstMateEditMode.state().draft.ops.some((op) => op.path.join('.') === 'changes.archive.tooltip' && op.op === 'unset'), null, { timeout: 3000 });
    assert.equal(await page.$$eval('.fm-em-dot', (els) => els.length), 0, 'no unexplained dots');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    if (!(await page.evaluate(() => !!window.FirstMateEditMode))) await on(page);

    // An empty slot: one small labelled drop zone at the end it fills from, not an outlined box.
    await page.evaluate(() => document.getElementById('slot-empty').scrollIntoView({ block: 'center' })); await frames(page);
    await page.waitForSelector('.fm-em-empty[data-em-add="slot:project.footer.extra"]');
    const zone = await (await page.$('.fm-em-empty')).boundingBox();
    const row = await (await page.$('#slot-empty')).boundingBox();
    assert.ok(zone.height <= 26 && zone.width < row.width / 2, 'compact');
    assert.ok(Math.abs(zone.x + zone.width - (row.x + row.width)) <= 2, 'at the end the slot fills from (its right)');
    assert.match(await page.textContent('.fm-em-empty'), /Footer extras/);

    // A modal over the slots: nothing of theirs shows through it; the topmost surface's slots still do.
    await page.evaluate(() => window.scrollTo(0, 0)); await frames(page);
    await page.mouse.move(archive.x, archive.y); await frames(page);
    assert.ok(await page.$$eval('.fm-em-slot', (els) => els.length) >= 2);
    await page.evaluate(() => { const veil = document.createElement('div'); veil.id = 'veil'; veil.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50'; const top = document.createElement('div'); top.className = 'row'; top.id = 'veil-slot'; top.style.cssText = 'position:fixed;left:40px;top:300px;z-index:51;background:#fff;padding:8px'; veil.append(top); document.body.append(veil); window.mountTestSlot(top, 'project.header.menu'); });
    await page.mouse.move(5, 5); await page.waitForTimeout(250); await frames(page);
    const shown = await page.$$eval('.fm-em-slot, .fm-em-add, .fm-em-chip, .fm-em-item', (els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left)]; }));
    const covered = await (await page.$('#slot-actions')).boundingBox();
    assert.ok(shown.every(([top]) => top > covered.y + covered.height + 20), `no chrome over the covered header (${JSON.stringify(shown)})`);
    assert.equal(await page.$$eval('.fm-em-slot', (els) => els.length), 1, 'only the slot on the modal is outlined');
    await page.evaluate(() => document.getElementById('veil').remove());
    await page.mouse.move(8, 8); await page.waitForTimeout(300); await page.mouse.move(12, 12); await frames(page); await frames(page);
    assert.ok(await page.$$eval('.fm-em-slot', (els) => els.length) >= 2, 'back when the modal closes');

    // An app's modal dialog (a flow's window) makes the rest of the page inert: edit mode's layer moves inside it so its
    // bar stays clickable, and comes back out when the dialog goes.
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'appdlg'; d.innerHTML = '<p>App window</p>'; document.body.append(d); d.showModal(); });
    await page.waitForFunction(() => document.querySelector('.fm-em')?.parentElement?.id === 'appdlg', null, { timeout: 1000 });
    await page.click('.fm-em-bar [data-em-menu]');
    await page.waitForSelector('.fm-em-bar [data-em-history-open]', { timeout: 1000 });
    await page.click('.fm-em-bar [data-em-menu]');
    await page.evaluate(() => document.getElementById('appdlg').remove());
    await page.waitForFunction(() => document.querySelector('.fm-em')?.parentElement === document.documentElement && document.querySelector('.fm-em').matches(':popover-open'), null, { timeout: 1000 });

    await page.evaluate(() => window.FirstMateEditMode.discard()); await frames(page);
    await page.evaluate(() => window.FirstMateEditMode.stop()); await frames(page);
    assert.equal(await page.$eval('#slot-actions [data-fm-slot-item="archive"]', (el) => el.getAttribute('title')), 'Archive this project', 'titles come back');
    assert.notEqual(await page.$eval('#fmTooltip', (el) => getComputedStyle(el).display), 'none', 'page tooltips come back');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: Ctrl+Shift+E from a frame and a text field; the console toggle takes one click, 20 times; outlines follow slots as they hide and unmount', async () => {
  const { page, context, errors } = await open();
  try {
    const active = () => page.evaluate(() => !!window.FirstMateEditables.active);
    const frame = page.frame({ url: /frame.html/ });
    await frame.waitForFunction(() => window.__ready);
    // The shortcut with focus inside a frame (the project window is one), then inside a text field of the page.
    await frame.focus('button[data-fm-slot-item]');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForFunction(() => !!window.FirstMateEditMode);
    assert.equal(await active(), true, 'on from inside the frame');
    await frame.focus('button[data-fm-slot-item]');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForFunction(() => !window.FirstMateEditMode);
    await page.focus('#flow-answer');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForFunction(() => !!window.FirstMateEditMode);
    assert.equal(await active(), true, 'on from a text field');
    // A handler that stops the key on its target cannot swallow it.
    await page.evaluate(() => document.getElementById('flow-answer').addEventListener('keydown', (e) => e.stopPropagation()));
    await page.focus('#flow-answer');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForFunction(() => !window.FirstMateEditMode);

    // Pressed again while edit mode is still starting (the draft is slow to load): it turns off once started, not lost.
    fixture.state.draftDelayMs = 600;
    await page.focus('#other');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => !!window.FirstMateEditMode), false, 'still starting');
    await page.keyboard.press('Control+Shift+E');
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => [!!window.FirstMateEditMode, window.FirstMateEditables.active, !!document.querySelector('.fm-em')].join()), 'false,false,false', 'the second press is not lost');
    fixture.state.draftDelayMs = 0;

    // The console section's toggle, with a button selected before each Turn off (it used to take two clicks).
    await page.evaluate(async () => {
      const pane = document.createElement('div'); pane.id = 'section'; pane.style.cssText = 'position:fixed;right:8px;bottom:8px;width:260px;background:#fff;z-index:10';
      document.body.append(pane);
      const module = await import('/libraries/edit-mode/edit-mode.js?v=' + window.FirstMateEditables.version); // the registry's own instance
      module.mountSection(pane, {}, window.FirstMateEditables);
    });
    const counts = [];
    for (let i = 0; i < 20; i += 1) {
      const turn = async (want) => {
        for (let n = 1; n <= 3; n += 1) {
          const b = await (await page.$('#section [data-em-toggle]')).boundingBox();
          await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
          if (await page.waitForFunction((w) => !!window.FirstMateEditables.active === w, want, { timeout: 3000 }).then(() => true, () => false)) return n;
        }
        return 99;
      };
      const onClicks = await turn(true);
      await page.waitForFunction(() => window.FirstMateEditMode && document.querySelector('.fm-em-bar button'));
      await select(page, SLOT, 'archive'); await frames(page);
      counts.push([onClicks, await turn(false)]);
    }
    assert.ok(counts.every(([a, b]) => a === 1 && b === 1), `one click each way, every time: ${JSON.stringify(counts)}`);

    // Outlines follow the page with no pointer movement: a hidden slot (a tab switched away) and a removed one draw
    // nothing; shown again, it is back.
    await on(page);
    const count = () => page.$$eval('.fm-em-slot', (els) => els.length);
    const has = (sel) => page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [...document.querySelectorAll('.fm-em-slot')].some((el) => { const o = el.getBoundingClientRect(); return Math.abs(o.top - (r.top - 3)) < 1.5 && Math.abs(o.left - (r.left - 3)) < 1.5; }); }, sel);
    const n = await count();
    assert.ok(await has('#slot-actions') && await has('#slot-menu'));
    await page.evaluate(() => { document.getElementById('slot-actions').style.display = 'none'; });
    await page.waitForFunction((k) => document.querySelectorAll('.fm-em-slot').length === k - 1, n, { timeout: 1000 });
    assert.ok(await has('#slot-menu'), 'the visible slot keeps its outline, moved with it');
    await page.evaluate(() => { document.getElementById('slot-actions').style.display = ''; });
    await page.waitForFunction((k) => document.querySelectorAll('.fm-em-slot').length === k, n, { timeout: 1000 });
    assert.ok(await has('#slot-actions'));
    await page.evaluate(() => document.getElementById('slot-menu').remove());
    await page.waitForFunction((k) => document.querySelectorAll('.fm-em-slot').length === k - 1, n, { timeout: 1000 });
    await page.evaluate(() => window.FirstMateEditMode.stop());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: a button goes into the slot\'s More (⋯) menu and back into the row (GP-376)', async () => {
  const { page, context, errors } = await open();
  try {
    await on(page);
    await select(page, SLOT, 'share'); await frames(page);
    const presentation = () => page.evaluate((target) => window.FirstMateEditables.draftFor(target)?.changes?.share?.presentation ?? null, SLOT);
    assert.equal(await page.getAttribute('.fm-em-popup [data-em-in-more]', 'aria-pressed'), 'false');
    await page.click('.fm-em-popup [data-em-in-more]'); await frames(page);
    assert.deepEqual(await presentation(), [{ below: 4000, show: 'overflow' }], 'into the More menu: always, whatever the width');
    assert.equal(await page.getAttribute('.fm-em-popup [data-em-in-more]', 'aria-pressed'), 'true');
    await page.click('.fm-em-popup [data-em-in-more]'); await frames(page);
    assert.deepEqual(await presentation(), [], 'back into the row: kept there explicitly');
    await page.evaluate(() => window.FirstMateEditMode.discard());
    await page.evaluate(() => window.FirstMateEditMode.stop());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: the + at a slot\'s end is reached across the gap and clicked', async () => {
  const { page, context, errors } = await open();
  try {
    await on(page);
    const last = await center(page, '#slot-actions [data-fm-slot-item="settings"]');
    await page.mouse.move(last.x, last.y); await frames(page);
    await page.waitForSelector('.fm-em-add[data-em-add="slot:project.header.actions"]');
    const pbox = await page.locator('.fm-em-add[data-em-add="slot:project.header.actions"]').boundingBox();
    const plus = { x: pbox.x + pbox.width / 2, y: pbox.y + pbox.height / 2 };
    // In small steps, as a hand moves: every point between the button and the + keeps it there.
    for (let i = 1; i <= 12; i += 1) {
      await page.mouse.move(last.x + ((plus.x - last.x) * i) / 12, last.y + ((plus.y - last.y) * i) / 12);
      await page.waitForTimeout(25);
      assert.ok(await page.$('.fm-em-add[data-em-add="slot:project.header.actions"]'), `the + stays at step ${i}`);
    }
    await page.mouse.down(); await page.mouse.up();
    await page.waitForFunction(() => window.FirstMateEditMode.state().selected?.id?.startsWith('org:'), null, { timeout: 2000 });
    // Leaving for the page (not the +): it goes after the grace period.
    await page.mouse.move(5, 700); await page.waitForTimeout(450); await frames(page);
    await page.evaluate(() => window.FirstMateEditMode.discard()); await frames(page);
    await page.evaluate(() => window.FirstMateEditMode.select(null, null)); await page.mouse.move(6, 700); await page.waitForTimeout(450); await frames(page);
    assert.equal(await page.$$eval('.fm-em-add[data-em-add="slot:project.header.actions"]', (els) => els.length), 0, 'gone once the pointer has left');
    await page.evaluate(() => window.FirstMateEditMode.stop());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('phone: taps select into a bottom sheet, every slot shows its +, the bar hides under the sheet', async () => {
  const { page, context, errors } = await open(375, 812);
  try {
    await page.evaluate(() => window.FirstMateEditables.enter());
    await page.waitForFunction(() => !!window.FirstMateEditMode);
    await frames(page);
    assert.equal(await page.$$eval('.fm-em-add', (els) => els.length), 3, 'a ghost + on every slot, no hover needed');
    await page.tap('#slot-actions [data-fm-slot-item="archive"]');
    await page.waitForSelector('.fm-em-popup.fm-em-sheet:not([hidden])');
    const sheet = await (await page.$('.fm-em-popup')).boundingBox();
    assert.ok(sheet.y + sheet.height >= 811 && sheet.width >= 374, 'a full-width sheet at the bottom');
    assert.equal(await page.$eval('.fm-em-bar', (el) => getComputedStyle(el).display), 'none');
    await page.tap('.fm-em-popup [data-em-open="move"]');
    await page.tap('.fm-em-popup [data-em-step="1"]'); await frames(page);
    assert.deepEqual((await labels(page)).map((l) => l.split('|')[0]), ['close', 'share', 'archive', 'settings'], 'Move → later');
    await page.tap('.fm-em-popup [data-em-close]'); await frames(page);
    assert.notEqual(await page.$eval('.fm-em-bar', (el) => getComputedStyle(el).display), 'none');
    await page.evaluate(() => window.FirstMateEditMode.discard());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('labels are read in their own catalogs: a flows_ key in the flows namespace, ns.key in ns, never as an edit-mode key', async () => {
  const { page, context, errors } = await open();
  try {
    await page.evaluate(() => {
      const seen = [];
      window.__langSeen = seen;
      window.PlatformLanguage = { text(ns, key, fallback) { seen.push(`${ns}:${key}`); if (ns === 'flows' && key === 'flows_param_preset_sheet') return 'Sheet (catalog)'; if (ns === 'edit-mode' && key === 'flows_param_preset_sheet') return 'WRONG NAMESPACE'; return fallback; } };
    });
    await on(page);
    await page.waitForSelector('.fm-em-flowbar [data-em-preset="wizard"]');
    assert.equal((await page.textContent('.fm-em-flowbar [data-em-preset="wizard"]')).trim(), 'Sheet (catalog)');
    const seen = await page.evaluate(() => window.__langSeen);
    assert.ok(seen.includes('flows:flows_param_preset_sheet') && !seen.includes('edit-mode:flows_param_preset_sheet'));
    await page.evaluate(() => window.FirstMateEditMode.stop());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the organization colour holds when edit mode is turned on again without a reload', async () => {
  const { page, context, errors } = await open();
  try {
    await page.evaluate(() => document.documentElement.style.setProperty('--primary', '#d93025'));
    const accent = () => page.evaluate(() => getComputedStyle(document.querySelector('.fm-em')).getPropertyValue('--em-accent').trim());
    for (let i = 1; i <= 3; i += 1) {
      await on(page);
      assert.equal(await accent(), 'rgb(217, 48, 37)', `the primary colour, time ${i}`);
      await page.evaluate(() => window.FirstMateEditMode.stop());
      await page.waitForFunction(() => !window.FirstMateEditMode);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('phone: edit mode is a handle on the right edge that covers none of the page controls; tapped, a bottom sheet; Presentation opens the flow sheet', async () => {
  const { page, context, errors } = await open(375, 812);
  try {
    await page.evaluate(() => window.FirstMateEditables.enter());
    await page.waitForFunction(() => !!window.FirstMateEditMode && document.querySelector('.fm-em-bar [data-em-expand]'));
    await frames(page);
    const handle = await (await page.$('.fm-em-bar')).boundingBox();
    assert.ok(handle.width <= 48 && handle.height <= 56 && handle.x + handle.width >= 374, `a small handle on the right edge (${JSON.stringify(handle)})`);
    assert.equal(await page.$$eval('.fm-em-flowbar', (els) => els.filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height).length), 0, 'no presentation pill over the flow on a phone');
    // None of the page's own controls is under it.
    const covered = await page.evaluate((h) => [...document.querySelectorAll('button, a, input')].filter((el) => !el.closest('.fm-em')).filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.right > h.x && r.left < h.x + h.width && r.bottom > h.y && r.top < h.y + h.height; }).map((el) => el.id || el.textContent.trim()), handle);
    assert.deepEqual(covered, []);
    await page.tap('.fm-em-bar [data-em-expand]'); await frames(page);
    const sheet = await (await page.$('.fm-em-bar')).boundingBox();
    assert.ok(sheet.width >= 374 && sheet.y + sheet.height >= 811, 'tapped: a full-width bottom sheet');
    assert.ok(await page.$('.fm-em-bar [data-em-publish]') && await page.$('.fm-em-bar [data-em-presentation]'));
    await page.tap('.fm-em-bar [data-em-presentation]'); await frames(page); await frames(page);
    await page.waitForSelector('.fm-em-flowsheet');
    assert.equal(await page.$eval('.fm-em-bar', (el) => getComputedStyle(el).display), 'none', 'the presentation sheet stands alone');
    await page.tap('.fm-em-flowsheet [data-em-sheet]'); await frames(page); await frames(page);
    assert.ok(await page.$('.fm-em-bar [data-em-expand]'), 'closed: back to the handle');
    await page.evaluate(() => window.FirstMateEditMode.stop());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
