// GP-346 (GP-342; docs/architecture/flows.md, "Agentic flows (GP-317)"): the report order and report status widgets of
// the agentic measurement order (public/libraries/flows/agentic-order-widgets.js). The project pane is a stub of
// FirstMateProjectLayout.frame whose child holds a stub of the report workflow's agenticOrder API, so this checks what the
// widgets do with it: one pane per workspace laid over the widget shown, the type buttons in the agent's message, the
// render's `set` values, and the exact words the person says. SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const file = (path) => readFile(new URL(`../public/${path}`, import.meta.url), 'utf8');
const PAGE = `<!doctype html><html><head><style>body{margin:0;font:14px Arial}.fmaf{position:fixed;inset:0;display:flex}.chat{width:360px}.fmaf-content{position:relative;flex:1}.fmaf-pane{position:absolute;inset:0;padding:12px 40px 40px 12px;box-sizing:border-box}.fmaf-pane[hidden]{display:none}</style></head>
<body><section class="fmaf"><div class="chat"></div><main class="fmaf-content" data-fmaf-content></main></section></body></html>`;

async function load(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: await file(path.slice(1)) });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await page.goto(`${ORIGIN}/portal/`);
  await page.evaluate(() => {
    window.said = []; window.opened = []; window.calls = [];
    // The report workflow's agentic order, as project-request/app.js gives it (Portal.modules.request.agenticOrder).
    const state = { ready: false, section: 'location', has_location: true, address: '1 Main St', ordered: false, type: 'residential', pins: 1, location_confirmed: false, scope_offered: true, scope: null, price: '$7',
      types: [{ key: 'residential', label: 'Residential', icon: 'fa-house', description: 'Houses', price: '$7 flat rate' }, { key: 'commercial', label: 'Commercial', icon: 'fa-building', description: 'Business', price: '$12 / structure' }, { key: 'multifamily', label: 'Multi-Family', icon: 'fa-city', description: 'Apartments', price: '$12 / structure' }],
      addons: [{ key: 'gutters', label: 'Gutters', price: '+$2', on: false }],
      expedite: { selected: 'standard_3_6', options: [{ key: 'standard_3_6', label: 'Less than 7 hours', standard: true }, { key: 'rush_1_3', label: 'Less than 3 hours', standard: false }] } };
    const listeners = new Set();
    const emit = () => { const copy = structuredClone(state); for (const fn of listeners) fn(copy); };
    const child = new EventTarget();
    child.Portal = { modules: { request: { agenticOrder: {
      state: () => structuredClone(state),
      onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      show: (section) => { window.calls.push(['show', section]); state.section = section; emit(); return section; },
      start: () => { window.calls.push(['start']); return true; },
      setType: (type) => { window.calls.push(['setType', type]); state.type = type; emit(); return true; },
      setScope: (scope) => { window.calls.push(['setScope', scope]); state.scope = scope; emit(); return true; },
      confirmLocation: (value) => { window.calls.push(['confirmLocation', value]); state.location_confirmed = value; emit(); return true; },
      setExpedite: (key) => { window.calls.push(['setExpedite', key]); state.expedite.selected = key; emit(); return true; },
      submit: () => true
    } } } };
    window.order = { state, emit, child };
    window.FirstMateProjectLayout = { frame(container, options) {
      const element = document.createElement('section'); element.className = 'r-project-docked-pane'; element.textContent = 'project pane';
      container.append(element); window.opened.push(options);
      setTimeout(() => options.onReady(child), 0);
      return { element, frame: element, remove: () => element.remove(), ready: true };
    } };
    const script = document.createElement('script'); script.src = '/libraries/flows/agentic-order-widgets.js'; document.head.append(script);
  });
  await page.waitForFunction(() => !!window.FirstMateAgenticOrderWidgets);
  await page.evaluate(() => {
    const content = document.querySelector('[data-fmaf-content]');
    const sources = window.FirstMateAgenticOrderWidgets.sources;
    const handles = {};
    window.ws = {
      show(id, render = null) {
        const section = id === 'report_status' ? 'status' : id.replace(/^order_/, '');
        for (const pane of content.querySelectorAll('.fmaf-pane')) pane.hidden = pane.dataset.id !== id;
        let pane = content.querySelector(`.fmaf-pane[data-id="${id}"]`);
        if (pane) { handles[id].refresh(render); return; }
        pane = document.createElement('div'); pane.className = 'fmaf-pane'; pane.dataset.id = id; content.append(pane);
        const widget = { id, source: id === 'report_status' ? 'report_status' : 'report_order', config: { section } };
        handles[id] = sources[widget.source].mount(pane, { orgId: 'o', subject: { project_id: 'p1' }, widget, render, say: (text) => window.said.push(text), done: () => {} });
      },
      card(section) {
        const card = document.createElement('div'); card.className = 'fma-wcard';
        card.innerHTML = sources.report_order.card({ widget: `order_${section}`, inline: true }, { subject: { project_id: 'p1' }, widget: { config: { section } } });
        document.querySelector('.chat').append(card);
        return card.innerHTML;
      }
    };
  });
  return { page, errors };
}

test('report order widgets share one pane, say what the person did and apply the agent\'s values', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const { page, errors } = await load(browser);
    // The property type in the agent's message: the three types, with prices.
    const card = await page.evaluate(() => window.ws.card('type'));
    assert.match(card, /Residential[\s\S]*Commercial[\s\S]*Multi-Family/);
    // The map: the agent already knows the scope (set), so applying it says nothing.
    await page.evaluate(() => window.ws.show('order_location', { set: { scope: 'roof' } }));
    await page.evaluate(() => { window.order.state.ready = true; window.order.emit(); });
    await page.waitForFunction(() => window.calls.some(([name, value]) => name === 'setScope' && value === 'roof'));
    assert.equal(await page.evaluate(() => window.opened.length), 1);
    assert.deepEqual(await page.evaluate(() => window.opened[0].options), { agentic: true, workflow: 'report', agenticSection: 'location' });
    // The pane lies over the map widget's slot.
    const fit = await page.evaluate(() => { const host = document.querySelector('.fmao-host').getBoundingClientRect(), slot = document.querySelector('[data-fmao-slot]').getBoundingClientRect(); return [Math.round(host.left - slot.left), Math.round(host.top - slot.top), Math.round(host.width - slot.width), document.querySelector('.fmao-host').classList.contains('is-shown')]; });
    assert.deepEqual(fit, [0, 0, 0, true]);
    // Left alone, the pane is not placed again on every frame (GP-361: it watched its own class change and hung the page).
    const frames = await page.evaluate(() => new Promise((resolve) => { let n = 0; const raf = window.requestAnimationFrame; window.requestAnimationFrame = (cb) => { n++; return raf.call(window, cb); }; setTimeout(() => { window.requestAnimationFrame = raf; resolve(n); }, 600); }));
    assert.ok(frames <= 2, `idle, the pane asked for ${frames} frames`);
    // A project without a location: the person finds the address in the map's address field.
    await page.evaluate(() => { window.order.state.has_location = false; window.order.emit(); window.order.state.has_location = true; window.order.state.address = '1 Main St, Springfield'; window.order.emit(); });
    assert.equal(await page.evaluate(() => window.said.at(-1)), 'The address is 1 Main St, Springfield.');
    // A tap on a type in the message: the order takes it and the person says it.
    await page.click('.fma-wcard [data-fmao-type="commercial"]');
    await page.waitForFunction(() => window.said.includes('Commercial'));
    assert.ok(await page.evaluate(() => window.calls.some(([name, value]) => name === 'setType' && value === 'commercial')));
    // The person checks "I have placed a pin on every structure".
    await page.evaluate(() => { window.order.state.location_confirmed = true; window.order.emit(); });
    assert.equal(await page.evaluate(() => window.said.at(-1)), 'I placed 1 pin and confirmed the location. It is a roof report.');
    // Options: the same pane, now on the options; Continue says the pick.
    await page.evaluate(() => window.ws.show('order_options'));
    await page.waitForFunction(() => window.calls.some(([name, value]) => name === 'show' && value === 'options'));
    await page.evaluate(() => { window.order.state.addons[0].on = true; window.order.state.expedite.selected = 'rush_1_3'; window.order.state.price = '$10.27'; window.order.emit(); });
    await page.click('[data-fmao-continue]');
    assert.equal(await page.evaluate(() => window.said.at(-1)), 'Roof report with gutters, delivery in less than 3 hours');
    assert.equal(await page.evaluate(() => window.opened.length), 1);
    // The agent confirming the location for the person is not said back.
    const count = await page.evaluate(() => window.said.length);
    await page.evaluate(() => { window.order.state.location_confirmed = false; window.order.emit(); window.ws.show('order_location', { set: { confirm_location: true } }); });
    await page.waitForFunction(() => window.calls.some(([name, value]) => name === 'confirmLocation' && value === true));
    assert.equal(await page.evaluate(() => window.said.length), count);
    // Review, then placed: the order is said and the review shows the report's status.
    await page.evaluate(() => window.ws.show('order_review'));
    await page.evaluate(() => window.order.child.dispatchEvent(new CustomEvent('fm:projects:optimistic-update', { detail: { project: { id: 'p1', workflow_state: 'measurement_ordered' } } })));
    assert.equal(await page.evaluate(() => window.said.at(-1)), 'I placed the order: Roof report with gutters, delivery in less than 3 hours, $10.27.');
    await page.evaluate(() => { window.order.state.ordered = true; window.order.emit(); });
    await page.waitForFunction(() => window.calls.at(-1)?.[0] === 'show' && window.calls.at(-1)?.[1] === 'status');
    // The report status uses the same pane.
    await page.evaluate(() => window.ws.show('report_status'));
    assert.equal(await page.evaluate(() => window.opened.length), 1);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/agentic-order-widgets.png` });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
