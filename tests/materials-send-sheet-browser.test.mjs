// The phone Send sheet for a materials list or a work order (materials/send-sheet.js, GP-399/GP-407): it opens into
// the drafted email (To prefilled from the first suggestion, the host's subject and message, the PDF attached), Pick
// items composes the email again from what is left, Send hands the host the email and the selection, Share gives the
// phone's share sheet the PDF as a file, and Escape or the page above it closes it. Runs the module and the window
// manager it loads in headless Chrome at 390x844 with a stub host, and the desktop Send dialog (openSendDialog) at
// 1440x900. SEND_SHEET_SCREENSHOT=<file.png> saves the sheet, its Pick items view and the dialog beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PUBLIC = path.resolve(import.meta.dirname, '../public');
const SCREENSHOT = process.env.SEND_SHEET_SCREENSHOT || '';
// Font Awesome only for the screenshot (the portal loads it from the CDN); the assertions never need it.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/fonts.css">${SCREENSHOT ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ''}
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}body{margin:0;background:#f2f4f7}</style></head>
<body><main style="padding:16px;font-size:14px">Ops tab</main></body></html>`;
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

async function open(t, hostOptions = {}, { desktop = false, nativeApp = false } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); return; }
    const file = path.join(PUBLIC, path.normalize(url.pathname));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    try { const body = await readFile(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const context = await browser.newContext(desktop
    ? { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }
    : { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.addInitScript(() => {
    // The phone's share sheet: records what it is given.
    window.shared = [];
    navigator.canShare = (data) => Array.isArray(data?.files) && data.files.every((file) => file instanceof File);
    navigator.share = async (data) => { window.shared.push({ title: data.title, text: data.text, files: (data.files || []).map((file) => ({ name: file.name, type: file.type, size: file.size })) }); };
  });
  // The FirstMate Android app's web view: no Web Share, blob links ignored; the app's saveFile opens the share sheet.
  if (nativeApp) await page.addInitScript(() => {
    delete Navigator.prototype.share; delete Navigator.prototype.canShare;
    delete navigator.share; delete navigator.canShare;
    window.saved = [];
    window.PhoneFeatures = { isNative: () => true, saveFile: async (blob, name) => { window.saved.push({ name, type: blob.type, size: blob.size }); return true; } };
  });
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.evaluate(async (options) => {
    const { openSendSheet, openSendDialog } = await import('/libraries/apps/materials/send-sheet.js');
    window.calls = { compose: [], send: [], pdf: [], openPdf: [], checklist: [], setup: 0, toasts: [], closed: 0 };
    const lists = [
      { id: 'ml_roof', title: 'Roofing materials', items: [
        { id: 'it_shingles', name: 'Architectural shingles', quantity: 32, unit: 'bundles' },
        { id: 'it_underlay', name: 'Synthetic underlayment', quantity: 4, unit: 'rolls' },
        { id: 'it_drip', name: 'Drip edge', quantity: 18, unit: 'pcs' }
      ] },
      { id: 'ml_vent', title: 'Ventilation', items: [{ id: 'it_ridge', name: 'Ridge vent', quantity: 3, unit: 'pcs' }] }
    ];
    const compose = (selection) => {
      window.calls.compose.push(selection);
      const names = lists.flatMap((list) => list.items).filter((item) => selection.itemIds.includes(item.id)).map((item) => `${item.quantity} ${item.unit} ${item.name}`);
      return { subject: `Materials for 12 Oak St (${names.length} items)`, text: `Hi Sam,\n\nPlease have these ready:\n${names.map((line) => `- ${line}`).join('\n')}\n\nThanks` };
    };
    const first = compose({ listIds: ['ml_roof', 'ml_vent'], itemIds: ['it_shingles', 'it_underlay', 'it_drip', 'it_ridge'] });
    window.calls.compose = [];
    window.host = {
      kind: 'material', title: 'Send materials list', lists,
      recipients: [{ name: 'ABC Supply', email: 'orders@abcsupply.test' }, { name: 'Sam Rivera', email: 'sam@crew.test' }],
      subject: first.subject, text: first.text, compose,
      canEmail: options.canEmail !== false,
      ...(options.canChecklist === false ? { canChecklist: false } : {}),
      setupEmail: async () => { window.calls.setup += 1; window.host.canEmail = true; },
      sendEmail: async (email) => { window.calls.send.push(email); },
      pdf: async (selection) => { window.calls.pdf.push(selection); return { blob: new Blob(['%PDF-1.4 stub'], { type: 'application/pdf' }), fileName: 'Roofing materials.pdf' }; },
      openPdf: (selection) => { window.calls.openPdf.push(selection); },
      openChecklist: (selection) => { window.calls.checklist.push(selection); },
      toast: (title, message, ok) => { window.calls.toasts.push({ title, message, ok }); },
      onClose: () => { window.calls.closed += 1; },
      container: document.body
    };
    if (options.labor) Object.assign(window.host, { kind: 'labor', title: 'Send work order', recipients: [{ name: 'Rivera Roofing crew', email: 'crew@rivera.test' }] });
    window.sheet = (options.desktop ? openSendDialog : openSendSheet)(window.host);
  }, { ...hostOptions, desktop });
  await page.locator(desktop ? 'dialog.ms-modal[open]' : '.fmss.fm-window').waitFor();
  return page;
}

const calls = (page) => page.evaluate(() => window.calls);

test('opens on a phone as the bottom sheet, prefilled with the first suggestion, the email and the PDF', async (t) => {
  const page = await open(t);
  const sheet = page.locator('.fmss');
  assert.equal(await sheet.getAttribute('data-window-sheet'), 'true');
  assert.equal(await page.locator('[data-fmss-to]').inputValue(), 'orders@abcsupply.test');
  assert.equal(await page.locator('[data-fmss-subject]').inputValue(), 'Materials for 12 Oak St (4 items)');
  assert.match(await page.locator('[data-fmss-text]').inputValue(), /32 bundles Architectural shingles/);
  assert.equal(await page.locator('[data-fmss-recipient="0"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-fmss-file-name]').textContent(), 'Materials list.pdf');
  assert.equal(await page.locator('.fmss-title').textContent(), 'Send materials list');
  assert.deepEqual(await page.locator('.fmss-act span').allTextContents(), ['Pick items', 'PDF', 'Checklist', 'Share']);
  assert.ok(await page.locator('[data-fmss-send] .fa-paper-plane').count());
  assert.equal(await page.locator('[data-fmss-setup]').isHidden(), true);
  // Touch targets: 36 px and up.
  for (const selector of ['[data-fmss-send]', '.fmss-act', '.fmss-chip', '.fmss .fm-window-controls [data-window-action=close]']) {
    const box = await page.locator(selector).first().boundingBox();
    assert.ok(box.height >= 36, `${selector} is ${box.height}px tall`);
  }
  // A suggestion chip changes To.
  await page.locator('[data-fmss-recipient="1"]').tap();
  assert.equal(await page.locator('[data-fmss-to]').inputValue(), 'sam@crew.test');
  assert.equal(await page.locator('[data-fmss-recipient="1"]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-fmss-recipient="0"]').tap();
  if (SCREENSHOT) { await page.waitForTimeout(400); await page.screenshot({ path: SCREENSHOT }); }
  assert.equal((await calls(page)).compose.length, 0);
});

test('Pick items leaves items out and composes the email again from what is left', async (t) => {
  const page = await open(t);
  await page.locator('[data-fmss-action="pick"]').tap();
  assert.equal(await page.locator('[data-fmss-pick]').isVisible(), true);
  assert.equal(await page.locator('[data-fmss-compose]').isHidden(), true);
  assert.equal(await page.locator('[data-fmss-pick-count]').textContent(), '4 of 4 items');
  await page.locator('[data-fmss-item="0:1"]').tap();
  await page.locator('[data-fmss-list="1"]').tap();
  const last = (await calls(page)).compose.at(-1);
  assert.deepEqual(last, { listIds: ['ml_roof'], itemIds: ['it_shingles', 'it_drip'] });
  assert.equal(await page.locator('[data-fmss-pick-count]').textContent(), '2 of 4 items');
  assert.equal(await page.locator('[data-fmss-action="pick"] span').textContent(), '2 of 4');
  assert.equal(await page.locator('[data-fmss-list="0"]').evaluate((input) => input.indeterminate), true);
  assert.equal(await page.locator('[data-fmss-file-name]').textContent(), 'Roofing materials.pdf');
  if (SCREENSHOT) await page.screenshot({ path: SCREENSHOT.replace(/\.png$/, '-pick.png') });
  await page.locator('[data-fmss-pick-done]').tap();
  assert.equal(await page.locator('[data-fmss-subject]').inputValue(), 'Materials for 12 Oak St (2 items)');
  assert.doesNotMatch(await page.locator('[data-fmss-text]').inputValue(), /underlayment|Ridge vent/);
  // What the person typed stays theirs.
  await page.locator('[data-fmss-subject]').fill('Pickup tomorrow');
  await page.locator('[data-fmss-action="pick"]').tap();
  await page.locator('[data-fmss-pick-all]').tap();
  await page.locator('[data-fmss-pick-done]').tap();
  assert.equal(await page.locator('[data-fmss-subject]').inputValue(), 'Pickup tomorrow');
  assert.match(await page.locator('[data-fmss-text]').inputValue(), /Ridge vent/);
  // Nothing picked: Send waits.
  await page.locator('[data-fmss-action="pick"]').tap();
  await page.locator('[data-fmss-pick-all]').tap();
  assert.equal(await page.locator('[data-fmss-send]').isDisabled(), true);
});

test('Send hands the host the email and the selection, then closes', async (t) => {
  const page = await open(t);
  await page.locator('[data-fmss-action="pick"]').tap();
  await page.locator('[data-fmss-item="1:0"]').tap();
  await page.locator('[data-fmss-pick-done]').tap();
  await page.locator('[data-fmss-text]').fill('See attached.');
  await page.locator('[data-fmss-send]').tap();
  await page.locator('.fmss').waitFor({ state: 'detached' });
  const result = await calls(page);
  assert.deepEqual(result.send, [{ to: 'orders@abcsupply.test', subject: 'Materials for 12 Oak St (3 items)', text: 'See attached.', selection: { listIds: ['ml_roof'], itemIds: ['it_shingles', 'it_underlay', 'it_drip'] } }]);
  assert.equal(result.toasts.at(-1).ok, true);
  assert.equal(result.closed, 1);
});

test('Send refuses a bad address and keeps the sheet open', async (t) => {
  const page = await open(t);
  await page.locator('[data-fmss-to]').fill('not-an-email');
  await page.locator('[data-fmss-send]').tap();
  const result = await calls(page);
  assert.equal(result.send.length, 0);
  assert.equal(result.toasts.at(-1).ok, false);
  assert.match(await page.locator('[data-fmss-to]').getAttribute('class'), /is-invalid/);
  assert.equal(await page.locator('.fmss').isVisible(), true);
});

test('without email set up, Send says Set up and opens the setup', async (t) => {
  const page = await open(t, { canEmail: false });
  assert.equal(await page.locator('[data-fmss-setup]').isVisible(), true);
  await page.locator('[data-fmss-send]').tap();
  await page.waitForFunction(() => window.calls.setup === 1);
  assert.equal((await calls(page)).send.length, 0);
  // The host set email up: the tag goes and the next Send sends.
  await page.locator('[data-fmss-setup]').waitFor({ state: 'hidden' });
  await page.locator('[data-fmss-send]').tap();
  await page.waitForFunction(() => window.calls.send.length === 1);
});

test('Share gives the phone\'s share sheet the PDF as a file', async (t) => {
  const page = await open(t);
  await page.locator('[data-fmss-action="share"]').tap();
  await page.waitForFunction(() => window.shared.length === 1);
  const [shared] = await page.evaluate(() => window.shared);
  assert.deepEqual(shared.files, [{ name: 'Roofing materials.pdf', type: 'application/pdf', size: 13 }]);
  assert.equal(shared.title, 'Materials for 12 Oak St (4 items)');
  assert.deepEqual((await calls(page)).pdf, [{ listIds: ['ml_roof', 'ml_vent'], itemIds: ['it_shingles', 'it_underlay', 'it_drip', 'it_ridge'] }]);
  // PDF and Checklist go to the host with the selection.
  await page.locator('[data-fmss-action="pdf"]').tap();
  await page.locator('[data-fmss-action="checklist"]').tap();
  const result = await calls(page);
  assert.equal(result.openPdf.length, 1);
  assert.equal(result.checklist.length, 1);
  assert.equal(await page.locator('.fmss').isVisible(), true);
});

test('in the FirstMate app (no Web Share) Share hands the PDF to the app\'s share sheet, every tap (GP-415)', async (t) => {
  const page = await open(t, {}, { nativeApp: true });
  assert.equal(await page.evaluate(() => typeof navigator.share), 'undefined');
  await page.locator('[data-fmss-action="share"]').tap();
  await page.waitForFunction(() => window.saved.length === 1);
  await page.waitForFunction(() => !document.querySelector('[data-fmss-action="share"]').disabled);
  await page.locator('[data-fmss-action="share"]').tap();
  await page.waitForFunction(() => window.saved.length === 2);
  assert.deepEqual(await page.evaluate(() => window.saved), [
    { name: 'Roofing materials.pdf', type: 'application/pdf', size: 13 },
    { name: 'Roofing materials.pdf', type: 'application/pdf', size: 13 }
  ]);
  assert.equal((await calls(page)).pdf.length, 1);
  assert.deepEqual((await calls(page)).toasts, []);
});

test('Escape goes back from Pick items, then closes; tapping the page above closes too', async (t) => {
  const page = await open(t);
  await page.locator('[data-fmss-action="pick"]').tap();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-fmss-compose]').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('.fmss').waitFor({ state: 'detached' });
  assert.equal((await calls(page)).closed, 1);
  assert.equal(await page.locator('.fm-window-backdrop:not([hidden])').count(), 0);

  const again = await open(t);
  await again.locator('.fm-window-backdrop.is-sheet').waitFor();
  await again.mouse.click(195, 30);
  await again.locator('.fmss').waitFor({ state: 'detached' });
  assert.equal((await calls(again)).closed, 1);
});

test('desktop: the Send dialog lays the lists out on the left and the email, PDF and checklist in tabs', async (t) => {
  const page = await open(t, { labor: true }, { desktop: true });
  const dialog = page.locator('dialog.ms-modal');
  assert.equal(await dialog.getAttribute('data-fmsd'), 'labor');
  assert.equal(await page.locator('.ms-head h2').textContent(), 'Send work order');
  assert.deepEqual((await page.locator('[data-ms-tab]').allTextContents()).map((label) => label.trim()), ['Email', 'Work order', 'Checklist']);
  assert.equal(await page.locator('[data-fmss-to]').inputValue(), 'crew@rivera.test');
  assert.equal(await page.locator('.ms-tile').count(), 2);
  assert.equal(await page.locator('[data-fmss-list-count="0"]').textContent(), '3/3');
  assert.equal(await page.locator('[data-fmss-setup]').isHidden(), true);
  if (SCREENSHOT) await page.screenshot({ path: SCREENSHOT.replace(/(-390x844)?\.png$/, '-dialog-1440x900.png') });
  // Leaving a list out composes again and the Checklist tab shows only what is picked.
  await page.locator('[data-fmss-list="1"]').click();
  assert.deepEqual((await calls(page)).compose.at(-1), { listIds: ['ml_roof'], itemIds: ['it_shingles', 'it_underlay', 'it_drip'] });
  assert.equal(await page.locator('[data-fmss-tile="1"]').evaluate((tile) => tile.classList.contains('is-picked')), false);
  await page.locator('[data-ms-tab="checklist"]').click();
  assert.deepEqual(await page.locator('[data-ms-checklist] p span').allTextContents(), ['Architectural shingles', 'Synthetic underlayment', 'Drip edge']);
  await page.locator('[data-ms-open-checklist]').click();
  assert.deepEqual((await calls(page)).checklist, [{ listIds: ['ml_roof'], itemIds: ['it_shingles', 'it_underlay', 'it_drip'] }]);
  // The PDF tab previews the host's PDF; the attachment chip goes there too.
  await page.locator('[data-ms-tab="email"]').click();
  await page.locator('[data-fmss-file]').click();
  await page.locator('[data-ms-preview] iframe').waitFor();
  assert.match(await page.locator('[data-ms-preview] iframe').getAttribute('src'), /^blob:/);
  assert.equal(await page.locator('[data-ms-foot="pdf"]').isVisible(), true);
  // Send from the Email tab.
  await page.locator('[data-ms-tab="email"]').click();
  await page.locator('[data-fmss-send]').click();
  await dialog.waitFor({ state: 'detached' });
  const result = await calls(page);
  assert.equal(result.send.length, 1);
  assert.equal(result.send[0].to, 'crew@rivera.test');
  assert.deepEqual(result.send[0].selection.listIds, ['ml_roof']);
  assert.equal(result.closed, 1);
});

test('desktop: without email set up Send carries the Setup pill and opens the setup; Escape closes', async (t) => {
  const page = await open(t, { labor: true, canEmail: false }, { desktop: true });
  assert.equal(await page.locator('.ms-setup-pill').isVisible(), true);
  await page.locator('[data-fmss-send]').click();
  await page.waitForFunction(() => window.calls.setup === 1);
  await page.locator('.ms-setup-pill').waitFor({ state: 'hidden' });
  assert.equal((await calls(page)).send.length, 0);
  // Dragging the divider widens the lists.
  const before = (await page.locator('.ms-left').boundingBox()).width;
  const grip = await page.locator('[data-ms-divider]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x + 120, grip.y + 200, { steps: 4 });
  await page.mouse.up();
  assert.ok((await page.locator('.ms-left').boundingBox()).width > before + 80);
  await page.keyboard.press('Escape');
  await page.locator('dialog.ms-modal').waitFor({ state: 'detached' });
  assert.equal((await calls(page)).closed, 1);
});

test('with Checklists off or not started, the Checklist button is there but disabled (GP-416)', async (t) => {
  const phone = await open(t, { canChecklist: false });
  const button = phone.locator('[data-fmss-action="checklist"]');
  assert.equal(await button.isVisible(), true);
  assert.equal(await button.isDisabled(), true);
  assert.match(await button.getAttribute('title'), /Turn on Checklists/);
  await button.tap({ force: true });
  assert.equal((await calls(phone)).checklist.length, 0);
  assert.equal(await phone.locator('[data-fmss-action="pdf"]').isDisabled(), false);
  const desktop = await open(t, { canChecklist: false }, { desktop: true });
  await desktop.locator('[data-ms-tab="checklist"]').click();
  assert.equal(await desktop.locator('[data-ms-open-checklist]').isDisabled(), true);
  assert.equal((await calls(desktop)).checklist.length, 0);
});
