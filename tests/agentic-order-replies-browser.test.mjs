// GP-378 (docs/architecture/flows.md, "Ordering a report as an agentic flow"): the parts of the agentic report order have
// no Continue buttons. Their answers to tap are the message's suggested replies, sent with the person's message for the
// order's domain to offer (`order_replies`), and a tap on one is answered in the order before the assistant sends it.
// The pins are confirmed by the order's check, notes and CC are asked one at a time, and a newer review folds the older
// one into "Previous order". The project pane is a stub with the report workflow's agenticOrder API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><body><section class="fmaf"><div class="fma-msgs"></div><main data-fmaf-content style="position:relative;height:400px"></main></section></body></html>`;

test('report order parts answer with suggested replies, a check confirms the pins, an older review folds', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(`../public${path}`, import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: PAGE });
    });
    await page.goto(`${ORIGIN}/portal/`);
    await page.evaluate(() => {
      window.said = []; window.calls = [];
      const notes = '<div class="r-group"><label>Notes for Technician</label><textarea id="rTechNotes" data-agentic-ref="r1"></textarea></div><div class="r-group"><label>CC for Reports</label><div class="r-cc-list"></div><button type="button" class="r-cc-add" data-agentic-ref="r2">Add CC</button></div>';
      const state = { ready: true, enabled: true, ordered: false, type: 'residential', type_chosen: false, scope: 'roof', pins: 1, location_confirmed: false, price: '$7', notes: 'steep',
        addons: [{ key: 'gutters', label: 'Gutters', on: false }, { key: 'holiday_lights', label: 'Holiday Lights', on: false }],
        expedite: { selected: 'standard', options: [{ key: 'standard', label: 'Less than 7 hours', standard: true }, { key: 'rush_1', label: 'Less than 1 hour', standard: false }] },
        parts: { pins: { shown: true, html: '<div id="rPinInfo">1 pin placed</div>' }, addons: { shown: true, html: '<button class="r-addon-toggle" data-report-addon="gutters">Gutters</button>' }, type: { shown: true, html: '<div id="rTypeGroup"><button class="r-type-btn selected" data-type="residential" data-agentic-ref="r3"><span class="r-type-label">Residential</span></button><button class="r-type-btn" data-type="commercial" data-agentic-ref="r4"><span class="r-type-label">Commercial</span></button></div>' }, delivery: { shown: true, html: '<button class="r-expedite-btn" data-expedite-option="standard" data-agentic-ref="r5">Less than 7 hours</button><button class="r-expedite-btn" data-expedite-option="rush_1" data-agentic-ref="r6">Less than 1 hour</button>' }, notes: { shown: true, html: notes }, review: { shown: true, html: '<button class="r-report-submit">Order</button>' } } };
      const listeners = new Set();
      const emit = () => { const copy = structuredClone(state); for (const fn of listeners) fn(copy); };
      const call = (name, apply) => (...args) => { window.calls.push([name, ...args]); apply(...args); emit(); return true; };
      const child = new EventTarget();
      child.Portal = { modules: { request: { agenticOrder: {
        state: () => structuredClone(state), onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, show: () => true, start: () => true,
        confirmLocation: call('confirmLocation', (value) => { state.location_confirmed = value; }),
        setAddon: call('setAddon', (key, on) => { state.addons.find((addon) => addon.key === key).on = on; }),
        setExpedite: call('setExpedite', (key) => { state.expedite.selected = key; }),
        setType: call('setType', (type) => { state.type = type; state.type_chosen = true; }),
        setNotes: call('setNotes', (value) => { state.notes = value; })
      } } } };
      window.order = { state, emit };
      window.FirstMateProjectLayout = { frame(container, options) { const element = document.createElement('section'); container.append(element); setTimeout(() => options.onReady(child), 0); return { element, frame: element, remove: () => element.remove(), ready: true }; } };
      const script = document.createElement('script'); script.src = '/libraries/flows/agentic-order-widgets.js'; document.head.append(script);
    });
    await page.waitForFunction(() => !!window.FirstMateAgenticOrderWidgets);
    await page.evaluate(() => {
      const msgs = document.querySelector('.fma-msgs');
      window.card = (section, render = { widget: `order_${section}`, inline: true }) => {
        const card = document.createElement('div'); card.className = 'fma-wcard';
        card.innerHTML = window.FirstMateAgenticOrderWidgets.sources.report_order.card(render, { subject: { project_id: 'p1' }, widget: { id: `order_${section}`, config: { section } }, element: msgs, say: (text, context) => window.said.push([text, context]) });
        msgs.append(card);
      };
      window.chips = (...labels) => { msgs.querySelector('.fma-replies')?.remove(); const row = document.createElement('div'); row.className = 'fma-actions fma-replies'; row.innerHTML = labels.map((label) => `<button class="fma-action" data-fma-reply="${label}">${label}</button>`).join(''); msgs.append(row); };
      window.card('type');
      window.card('pins');
    });
    await page.waitForFunction(() => document.querySelector('.fmao-part[data-fmao-part="pins"] .fmao-check'));
    // GP-380: a project with no type yet shows the types with none selected, not the residential default.
    assert.equal(await page.locator('.fmao-part[data-fmao-part="type"] .r-type-btn').count(), 2);
    assert.equal(await page.locator('.fmao-part[data-fmao-part="type"] .r-type-btn.selected').count(), 0);
    await page.evaluate(() => { window.order.state.type_chosen = true; window.order.emit(); });
    await page.waitForFunction(() => document.querySelectorAll('.fmao-part[data-fmao-part="type"] .r-type-btn.selected').length === 1);
    // No Pins placed button: the check confirms the pins and says so, with the add-ons' answers to tap.
    assert.equal(await page.locator('.fmao-part [data-fmao-go="pins"]:not(.fmao-check)').count(), 0);
    await page.click('.fmao-check');
    await page.waitForFunction(() => window.said.length === 1);
    assert.deepEqual(await page.evaluate(() => window.said[0][0]), 'I placed 1 pin.');
    assert.deepEqual(await page.evaluate(() => [window.said[0][1].order_next, window.said[0][1].order_replies]), ['addons', 'No add-ons\nBoth\nContinue']);
    assert.ok(await page.evaluate(() => window.calls.some(([name, value]) => name === 'confirmLocation' && value === true)));
    // Add-ons: no Continue button; "Both" turns them all on and goes on, with the delivery speeds to tap.
    await page.evaluate(() => { window.card('addons'); window.chips('No add-ons', 'Both', 'Continue'); });
    assert.equal(await page.locator('.fmao-part[data-fmao-part="addons"] .fmao-go').count(), 0);
    await page.click('[data-fma-reply="Both"]');
    await page.waitForFunction(() => window.said.length === 2);
    assert.equal(await page.evaluate(() => window.said[1][0]), 'Add Gutters and Holiday Lights.');
    // A delivery speed is its own answer (GP-380): no Continue among the speeds.
    assert.deepEqual(await page.evaluate(() => [window.said[1][1].order_next, window.said[1][1].order_replies]), ['delivery', 'No rush\nLess than 1 hour']);
    assert.equal(await page.locator('.fma-replies').count(), 0);
    // Delivery: a speed is picked and said.
    await page.evaluate(() => { window.card('delivery'); window.chips('No rush', 'Less than 1 hour'); });
    await page.click('[data-fma-reply="Less than 1 hour"]');
    await page.waitForFunction(() => window.said.length === 3);
    assert.deepEqual(await page.evaluate(() => [window.said[2][0], window.said[2][1].order_next, window.said[2][1].order_replies]), ['Delivery in less than 1 hour.', 'notes', 'No notes\nContinue']);
    // A tap on a speed in the part picks it and goes on, as its reply does.
    await page.click('.fmao-part[data-fmao-part="delivery"] [data-expedite-option="standard"]');
    await page.waitForFunction(() => window.said.length === 4);
    assert.deepEqual(await page.evaluate(() => [window.said[3][0], window.said[3][1].order_next, window.order.state.expedite.selected]), ['Standard delivery.', 'notes', 'standard']);
    await page.evaluate(() => { window.said.pop(); });
    // Notes alone, then CC alone.
    await page.evaluate(() => { window.card('notes'); window.chips('No notes', 'Continue'); });
    assert.deepEqual(await page.evaluate(() => { const part = document.querySelector('.fmao-part[data-fmao-part="notes"]'); return [!!part.querySelector('textarea'), !!part.querySelector('.r-cc-add')]; }), [true, false]);
    await page.click('[data-fma-reply="No notes"]');
    await page.waitForFunction(() => window.said.length === 4);
    assert.deepEqual(await page.evaluate(() => [window.said[3][0], window.said[3][1].order_next, window.said[3][1].order_replies]), ['No notes.', 'cc', 'No\nContinue']);
    await page.evaluate(() => { window.card('cc'); window.chips('No', 'Continue'); });
    assert.deepEqual(await page.evaluate(() => { const part = document.querySelector('.fmao-part[data-fmao-part="cc"]'); return [!!part.querySelector('textarea'), !!part.querySelector('.r-cc-add')]; }), [false, true]);
    await page.click('[data-fma-reply="No"]');
    await page.waitForFunction(() => window.said.length === 5);
    assert.deepEqual(await page.evaluate(() => [window.said[4][0], window.said[4][1].order_next]), ['No CC.', 'review']);
    // A reply that is not the newest part's answer goes to the assistant as it is.
    await page.evaluate(() => { window.card('review'); window.chips('Continue'); document.querySelector('[data-fma-reply="Continue"]').addEventListener('click', () => { window.sent = true; }); });
    await page.click('[data-fma-reply="Continue"]');
    assert.equal(await page.evaluate(() => window.sent), true);
    // A change after the review shows the review again, and the older review folds into "Previous order".
    await page.evaluate(() => window.card('addons', { widget: 'order_addons', inline: true, set: { addons: 'gutters' } }));
    assert.equal(await page.locator('.fmao-part[data-fmao-part="review"]').count(), 2);
    await page.evaluate(() => { window.order.state.price = '$9'; window.order.emit(); });
    await page.waitForFunction(() => document.querySelectorAll('.fmao-part[data-fmao-folded] .fmao-previous').length === 1);
    assert.equal(await page.locator('.fmao-part[data-fmao-part="review"]:not([data-fmao-folded]) .r-report-submit').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
