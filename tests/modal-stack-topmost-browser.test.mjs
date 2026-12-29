// GP-580: whatever opens last is on top, whoever opened it. The flow launcher's dev selector opened from Send
// materials (a native <dialog>.showModal(), in the browser's top layer) sat under it and inert, whatever its z-index.
// The portal's one modal stack (Portal.modals, public/portal/scripts/core.js createModalManager) now orders every
// registered overlay by when it opened, and lifts one registered while a native modal is open into the top layer
// after it. Runs the real stack and the real launcher (public/libraries/flows/launch.js) in Chromium: each overlay,
// opened from inside the one before (in the page and in a project window's frame), is what its centre hits and takes
// real clicks; closing them gives the page back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');

const CORE = read('portal/scripts/core.js');
const start = CORE.indexOf('  function createModalManager(){');
const end = CORE.indexOf('\n  }\n', CORE.indexOf('return { register, unregister, bringToFront', start)) + 4;
assert.ok(start > 0 && end > start, 'createModalManager is in core.js');
const STACK = `${CORE.slice(start, end)}\nwindow.Portal = { modals: createModalManager() };`;
const LAUNCH = read('libraries/flows/launch.js');

// The flows API as the launcher reads it: the point has a flow tagged, and this person gets the dev selector.
const API = `window.PlatformAPI = { baseUrl: () => 'https://dev.example/v1/platform', request: async (url) => {
  if (/\\/launch-points$/.test(url)) return { tagged: { 'operations.suppliers.setup': ['flow:suppliers_setup'] } };
  return { selector: true, can_set_default: true, revision: 1, default_id: 'flow:suppliers_setup',
    candidates: [{ id: 'flow:suppliers_setup', kind: 'agentic', flow_id: 'suppliers_setup', label: 'Agentic supplier setup', source: 'library' }] };
} };
// An overlay the way the flow styles open one: a full-page backdrop on body, registered with the stack.
window.openOverlay = (id, z) => {
  const el = document.createElement('div');
  el.id = id;
  el.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;background:rgba(0,0,0,.3)' + (z ? ';z-index:' + z : '');
  el.innerHTML = '<div class="card" style="width:320px;height:200px;background:#fff"><button type="button">' + id + '</button></div>';
  el.querySelector('button').onclick = () => (window.clicks ||= []).push(id);
  document.body.append(el);
  el.handle = window.Portal.modals.register(el, { id, closeOnEscape: true, onClose: () => el.remove() });
  return el;
};
window.pickSetup = () => { window.picked = FirstMateFlowLaunch.choose('operations.suppliers.setup', { orgId: 'org-1',
  candidates: [{ id: 'guided', kind: 'guided_setup', experience_id: 'operations.suppliers.setup', label: 'Set up your suppliers' }] }); };`;

// Send materials: a native modal dialog over the page, with the supplier tile's Setup button.
const PAGE = `<!doctype html><html><head></head><body style="margin:0;font:14px sans-serif">
  <div id="home"><span id="before"></span><div id="persist" style="position:fixed;inset:0;z-index:5;background:rgba(0,0,0,.2)"><button id="persistButton">Top up</button></div><span id="after"></span></div>
  <dialog id="send" style="width:900px;height:600px"><h2>Send materials</h2><button id="setup" onclick="pickSetup()">Setup</button><button id="sendButton" onclick="(window.clicks ||= []).push('send')">Send</button></dialog>
</body></html>`;

/** Whether the last element matching `selector` is what its centre (and two more points) hits. */
function onTop(frame, selector) {
  return frame.evaluate((selector) => {
    const el = [...document.querySelectorAll(selector)].at(-1);
    if (!el) return false;
    const box = el.getBoundingClientRect();
    return [[.5, .5], [.2, .3], [.8, .7]].every(([x, y]) => el.contains(document.elementFromPoint(box.left + box.width * x, box.top + box.height * y)));
  }, selector);
}
const modalCount = (frame) => frame.evaluate(() => document.querySelectorAll(':modal').length);
const layers = (frame) => frame.evaluate(() => document.querySelectorAll('dialog.fm-modal-layer').length);

async function load(frame) {
  await frame.addScriptTag({ content: STACK });
  await frame.addScriptTag({ content: API });
  await frame.addScriptTag({ content: LAUNCH });
}

test('the launcher, the setup it opens and what that opens are each on top of a native modal and take clicks', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(PAGE);
    await load(page);
    await page.evaluate(() => document.getElementById('send').showModal());

    // Setup → the dev selector: above Send materials, in a top-layer host of its own, and a real click picks.
    await page.click('#setup');
    await page.waitForSelector('.fm-fl [data-fl-launch]');
    assert.equal(await onTop(page, '.fm-fl'), true, 'the selector is on top of Send materials');
    assert.equal(await layers(page), 1);
    await page.click('.fm-fl [data-candidate="flow:suppliers_setup"] [data-fl-launch]', { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.picked.then((pick) => pick?.id)), 'flow:suppliers_setup');
    assert.equal(await page.locator('.fm-fl-backdrop').count(), 0);
    assert.deepEqual([await layers(page), await modalCount(page)], [0, 1], 'the host went with it: only Send materials is modal');

    // The setup it launches, then a modal from inside the setup (its own CSS z-index lower), then a native dialog
    // from inside that: each is on top and clickable.
    await page.evaluate(() => openOverlay('setup-flow', 2147483300));
    assert.equal(await onTop(page, '#setup-flow .card'), true, 'the setup is on top');
    await page.click('#setup-flow button', { timeout: 3000 });
    await page.evaluate(() => openOverlay('inner-modal', 10));
    assert.equal(await onTop(page, '#inner-modal .card'), true, 'a modal opened from the setup is on top of it');
    await page.click('#inner-modal button', { timeout: 3000 });
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'native-inner'; d.innerHTML = '<button>OK</button>'; document.body.append(d); d.showModal(); });
    assert.equal(await onTop(page, '#native-inner'), true);
    await page.evaluate(() => document.getElementById('native-inner').remove());
    assert.equal(await onTop(page, '#inner-modal .card'), true);

    // Escape closes the top one only; then the setup's; Send materials is usable again.
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#inner-modal').count(), 0);
    assert.equal(await onTop(page, '#setup-flow .card'), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#setup-flow').count(), 0);
    assert.deepEqual([await layers(page), await modalCount(page)], [0, 1]);
    await page.click('#sendButton', { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.clicks), ['setup-flow', 'inner-modal', 'send']);

    // Escape on the selector closes the selector, not Send materials.
    await page.click('#setup');
    await page.waitForSelector('.fm-fl [data-fl-launch]');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.picked), null);
    assert.equal(await page.evaluate(() => document.getElementById('send').open), true);
    assert.deepEqual([await layers(page), await modalCount(page)], [0, 1]);

    // An owner that removes its overlay without leaving the stack does not leave the page inert.
    await page.evaluate(() => openOverlay('forgotten').remove());
    await page.waitForFunction(() => !document.querySelector('dialog.fm-modal-layer'));
    assert.equal(await modalCount(page), 1);

    // A kept overlay (a top-up dialog shown and hidden again) is lifted while open and goes back where it was.
    await page.evaluate(() => { window.persist = Portal.modals.register(document.getElementById('persist'), { id: 'persist' }); });
    assert.equal(await onTop(page, '#persist'), true);
    await page.click('#persistButton', { timeout: 3000 });
    await page.evaluate(() => window.persist.unregister());
    assert.deepEqual(await page.evaluate(() => [...document.getElementById('home').children].map((el) => el.id)), ['before', 'persist', 'after']);
    assert.equal(await layers(page), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('without a native modal the newest registered overlay is on top, whatever its own z-index', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent('<!doctype html><html><head></head><body style="margin:0"></body></html>');
    await load(page);
    await page.evaluate(() => { openOverlay('high', 2147483560); openOverlay('low', 1); });
    assert.equal(await onTop(page, '#low .card'), true, 'the newer one, though its CSS says 1');
    assert.equal(await layers(page), 0, 'no top layer without a native modal');
    // Its own z-index is a floor: registering never lowers an overlay.
    assert.equal(await page.evaluate(() => Number(document.getElementById('high').style.zIndex)), 2147483560);
    await page.evaluate(() => document.getElementById('high').handle.bringToFront());
    assert.equal(await onTop(page, '#high .card'), true);
    // The launcher opened from it is on top of both.
    await page.evaluate(() => pickSetup());
    await page.waitForSelector('.fm-fl [data-fl-launch]');
    assert.equal(await onTop(page, '.fm-fl'), true);
    await page.click('.fm-fl [data-fl-close]', { timeout: 3000 });
    assert.equal(await page.evaluate(() => Portal.modals.snapshot().map((entry) => entry.id).join()), 'low,high');
  } finally { await browser.close(); }
});

test('in a project window frame, the launcher opened from a native modal there is on top and takes clicks', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(`<!doctype html><html><head></head><body style="margin:0">
      <div id="window" style="position:fixed;inset:40px;z-index:10;background:#fff"><iframe style="width:100%;height:100%;border:0"></iframe></div></body></html>`);
    await page.addScriptTag({ content: STACK });
    await page.evaluate(() => Portal.modals.register(document.getElementById('window'), { id: 'project-window' }));
    const frame = page.frames().find((entry) => entry.parentFrame());
    await frame.setContent(PAGE);
    await load(frame);
    await frame.evaluate(() => document.getElementById('send').showModal());
    await frame.click('#setup');
    await frame.waitForSelector('.fm-fl [data-fl-launch]');
    assert.equal(await onTop(frame, '.fm-fl'), true, 'the selector is on top of Send materials in the frame');
    await frame.click('.fm-fl [data-candidate="flow:suppliers_setup"] [data-fl-launch]', { timeout: 3000 });
    assert.equal(await frame.evaluate(() => window.picked.then((pick) => pick?.id)), 'flow:suppliers_setup');
    await frame.evaluate(() => openOverlay('setup-flow'));
    assert.equal(await onTop(frame, '#setup-flow .card'), true);
    await frame.click('#setup-flow button', { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => Portal.modals.snapshot().map((entry) => entry.id)), ['project-window'], 'each document has its own stack');
  } finally { await browser.close(); }
});

test("platform-ui's confirm opened in the top modal of two stays there", async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(PAGE.replace('</body>', '<dialog id="second" style="width:600px;height:400px"><button id="ask">Remove</button></dialog></body>'));
    await load(page);
    await page.addScriptTag({ content: read('libraries/platform-ui/platform-ui.js') });
    await page.evaluate(() => { document.getElementById('send').showModal(); document.getElementById('second').showModal(); document.getElementById('ask').focus(); window.answer = window.confirm('Remove it?'); });
    await page.waitForSelector('.fm-dialog [data-dialog-ok]');
    assert.equal(await layers(page), 0, 'not lifted out of the dialog it was put in');
    assert.equal(await onTop(page, '.fm-dialog'), true);
    await page.click('.fm-dialog [data-dialog-ok]', { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.answer), true);
  } finally { await browser.close(); }
});

test('Escape in a window goes to the side panel open in it first, then to the window', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent('<!doctype html><body></body>');
    await page.addScriptTag({ content: STACK });
    await page.addScriptTag({ content: API });
    await page.addScriptTag({ content: read('libraries/side-panel/side-panel.js') });
    await page.evaluate(() => {
      const card = openOverlay('window').querySelector('.card');
      card.style.position = 'relative';
      card.insertAdjacentHTML('beforeend', '<input id="find" data-fm-escape>');
      window.typed = true; window.asked = 0;
      window.panel = FirstMateSidePanel.open(card, { label: 'Bill', canClose: () => { window.asked += 1; return !window.typed; }, mount: (body) => { body.innerHTML = '<input id="amount">'; } });
    });
    const state = () => page.evaluate(() => [window.asked, window.panel.isOpen(), !!document.getElementById('window')]);
    await page.focus('#amount');
    await page.keyboard.press('Escape');
    assert.deepEqual(await state(), [1, true, true], 'what was typed is asked about, and the window stays');
    await page.evaluate(() => { window.typed = false; document.activeElement.blur(); });
    await page.keyboard.press('Escape');
    assert.deepEqual(await state(), [2, false, true], 'with nothing focused too');
    await page.focus('#find');
    await page.keyboard.press('Escape');
    assert.deepEqual(await state(), [2, false, true], 'a field with its own use for the key keeps the window open');
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.deepEqual(await state(), [2, false, false]);
  } finally { await browser.close(); }
});
