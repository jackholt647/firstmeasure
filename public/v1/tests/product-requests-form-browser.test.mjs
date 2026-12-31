// GP-778: the one form people send FirstMate an idea, a problem or a question with
// (libraries/product-requests/requests.js), as Settings and Help show it. Chrome runs the real form, its stylesheet and
// PlatformAPI; the kinds of request are the ones in the config library's snapshot, and the server is answered here.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const ROOT = new URL('../../', import.meta.url), ORIGIN = 'http://localhost:4178', FORM = '/libraries/product-requests/requests.';
const kinds = new URL('v1/config-library/snapshot/request_type/', ROOT);
const types = await Promise.all((await readdir(kinds)).map(async (name) => { const { id, title, data } = JSON.parse(await readFile(new URL(name, kinds), 'utf8')); return { id, title, revision: 1, data }; }));
const inOrder = [...types].sort((a, b) => (a.data.order || 0) - (b.data.order || 0));
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;font:14px system-ui}main{padding:10px}#place{max-width:100%}</style></head><body>
<main><h2>Settings <button id="opener"><i>i</i></button></h2><div id="place"></div><p style="height:200px"></p><button id="elsewhere">Elsewhere</button></main>
<script>window.__APP={userOrgId:'org_1',orgId:'org_other'};window.toasts=[];window.PlatformUI={showToast:(...a)=>toasts.push(a)};
window.Portal={assistantContext:{read:()=>({app:'portal.scheduling',tab:'scheduling',app_label:'Schedule',subtab:'week',subtab_label:'Week',route:{tab:'scheduling',sub:'week',q:'Dana Whitfield'},projectId:'prj_9',project:{title:'Dana Whitfield'}})}};</script>
<script src="/libraries/platform-api/platform-api.js"></script></body></html>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const photo = (name = 'roof.png') => ({ name, mimeType: 'image/png', buffer: PNG });

let browser;
before(async () => { browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) }); });
after(() => browser?.close());

/** `answers.send` / `answers.upload` take the number of the try and may give another answer ({ status, json } or 'drop'). */
async function start(t, { width = 1200, answers = {}, load = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage(), sent = [], uploads = [], loaded = [], errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await context.route('**/*', async (route) => {
    const request = route.request(), { pathname } = new URL(request.url());
    const answer = (given, json) => (given === 'drop' ? route.abort() : route.fulfill(given || { json }));
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (pathname.startsWith('/libraries/')) {
      loaded.push(pathname);
      const body = await readFile(new URL('.' + pathname, ROOT)).catch(() => null);
      return body ? route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body }) : route.fulfill({ status: 404, body: '' });
    }
    if (pathname === '/v1/config-library/read/request_type') return route.fulfill({ json: { ok: true, entries: types } });
    if (pathname === '/v1/product-requests/organizations/org_1/attachments') {
      uploads.push(request.postDataBuffer()?.toString('latin1') || '');
      return answer(await answers.upload?.(uploads.length), { ok: true, attachment: { media_id: `media_${uploads.length}` } });
    }
    if (pathname === '/v1/product-requests/organizations/org_1/requests') {
      sent.push(request.postDataJSON());
      return answer(await answers.send?.(sent.length), { value: { id: `req_${sent.length}`, type: sent.at(-1).input.type }, receipt: {} });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(ORIGIN + '/');
  if (load) { await page.addScriptTag({ url: `${FORM}js` }); }
  const open = (options = {}) => page.evaluate((given) => { window.result = 'waiting'; FirstMateRequests.open({ anchor: document.getElementById('opener'), place: 'settings', ...given }).then((value) => { window.result = value; }); }, options)
    .then(() => page.locator('.fmrq-panel.is-open textarea').waitFor()).then(() => page.locator('.fmrq [data-type]').first().waitFor());
  const mount = (options = {}) => page.evaluate((given) => { window.changes = []; window.told = []; window.form = FirstMateRequests.mount(document.getElementById('place'), { place: 'help', onChange: (value) => changes.push(value), onSent: (value) => told.push([value, !!document.querySelector('.fmrq.is-sent')]), ...given }); }, options).then(() => page.locator('.fmrq [data-type]').first().waitFor());
  return { page, sent, uploads, loaded, errors, open, mount, box: page.locator('.fmrq textarea'), send: page.locator('.fmrq-send'), note: page.locator('.fmrq-note.is-on'), files: page.locator('.fmrq-file:not([data-leaving])') };
}
const gone = (page) => page.waitForFunction(() => !document.querySelector('.fmrq'));

test('each kind of request sends its own body, with where the person was and nothing from the screen', async (t) => {
  const { page, sent, errors, open, box, send } = await start(t);
  for (const [index, type] of inOrder.entries()) {
    await open();
    await box.fill(`Words for ${type.id}`);
    await page.locator(`.fmrq [data-type="${type.id}"]`).click();
    assert.equal(await box.inputValue(), `Words for ${type.id}`, 'what was typed stays');
    assert.equal(await box.getAttribute('placeholder'), type.data.placeholder);
    assert.equal(await page.locator('.fmrq [aria-checked="true"]').innerText(), type.data.label);
    await send.click();
    await page.locator('.fmrq.is-sent').waitFor();
    assert.equal(await page.locator('.fmrq-sent').innerText(), 'Sent');
    await gone(page);
    const { input, idempotencyKey } = sent[index];
    assert.match(idempotencyKey, /^[\w-]{20,}$/);
    const { context, ...says } = input;
    assert.deepEqual(says, { type: type.id, text: `Words for ${type.id}` });
    assert.deepEqual({ ...context, device: '' }, { app: 'portal.scheduling', tab: 'week', screen: 'Schedule › Week', path: '/?tab=scheduling&sub=week', project_id: 'prj_9', device: '', place: 'settings' });
    assert.match(context.device, /^desktop, .*1200x800$/);
    assert.equal((await page.evaluate(() => window.result)).id, `req_${index + 1}`);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'opener', 'back to the button');
  }
  assert.equal(new Set(sent.map((body) => body.idempotencyKey)).size, inOrder.length);
  assert.doesNotMatch(JSON.stringify(sent), /Whitfield/, 'never a customer’s name');
  assert.deepEqual(errors, []);
});

test('in place it starts again after a request, ready for the next one', async (t) => {
  const { page, sent, mount, box, send } = await start(t);
  await mount();
  const height = () => page.locator('.fmrq').evaluate((node) => node.offsetHeight);
  const before = await height();
  for (const words of ['First', 'Second']) {
    await box.fill(words); await send.click();
    await page.locator('.fmrq.is-sent').waitFor();
    assert.equal(await height(), before, 'what is around it stays put');
    await page.locator('.fmrq:not(.is-sent)').waitFor();
    assert.equal(await box.inputValue(), '');
    assert.equal(await box.getAttribute('placeholder'), inOrder[0].data.placeholder);
    assert.equal(await send.isDisabled(), true, 'nothing to send yet');
  }
  assert.deepEqual(sent.map((body) => [body.input.text, body.input.type, body.input.context.place]), [['First', inOrder[0].id, 'help'], ['Second', inOrder[0].id, 'help']]);
});

test('a send that fails keeps everything, and Try again uses the same key', async (t) => {
  const answers = { send: (n) => (n === 1 ? { status: 500, json: { message: 'column "x" does not exist' } } : n === 2 ? 'drop' : n === 3 ? { status: 429, json: { message: 'Too many requests. Try again in a minute.' } } : null) };
  const { page, sent, open, box, send, note, files } = await start(t, { answers });
  await open();
  await box.fill('The totals are wrong');
  await page.locator('.fmrq [data-files]').setInputFiles([photo()]);
  await page.locator('.fmrq-file[data-state="ready"]').waitFor();
  await send.click(); await note.waitFor();
  assert.equal(await note.locator('span').innerText(), 'It was not sent.', 'never the server’s own error');
  assert.equal(await box.inputValue(), 'The totals are wrong'); assert.equal(await files.count(), 1);
  for (const words of ['It was not sent.', 'Too many requests. Try again in a minute.']) {
    await note.getByRole('button', { name: 'Try again' }).click();
    await page.waitForFunction((text) => document.querySelector('.fmrq-note.is-on span')?.textContent === text && !document.querySelector('.fmrq.is-busy'), words);
  }
  await note.getByRole('button').click(); await gone(page);
  assert.equal(sent.length, 4);
  for (const body of sent) assert.deepEqual(body, sent[0], 'the same request each time, key included');
});

test('changed words are another request; a key a release made useless is replaced', async (t) => {
  const answers = { send: (n) => (n === 1 ? { status: 500, json: {} } : n === 2 ? { status: 409, json: { code: 'action_idempotency_conflict', message: 'internal' } } : null) };
  const { page, sent, open, box, send, note } = await start(t, { answers });
  await open(); await box.fill('One'); await send.click(); await note.waitFor();
  await box.fill('One, and two');
  assert.equal(await page.locator('.fmrq-note.is-on').count(), 0, 'the line goes once something changed');
  await send.click(); await note.waitFor();
  assert.equal(await note.locator('span').innerText(), 'It was not sent.');
  await note.getByRole('button').click(); await gone(page);
  assert.equal(new Set(sent.map((body) => body.idempotencyKey)).size, 3);
});

test('files: added, removed, pasted, refused when too many, too big or of another kind', async (t) => {
  const { page, sent, uploads, open, box, send, note, files } = await start(t);
  await open(); await box.fill('See these');
  const pick = page.locator('.fmrq [data-files]');
  assert.match(await pick.getAttribute('accept'), /^image\/\*,video/, 'a phone offers its camera and library');
  assert.equal(await page.locator('.fmrq-attach').getAttribute('aria-label'), 'Add photos or files');
  await pick.setInputFiles([photo('a.png'), { name: 'steps.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') }]);
  await page.waitForFunction(() => document.querySelectorAll('.fmrq-file[data-state="ready"]').length === 2);
  assert.equal(await files.first().locator('img').count(), 1, 'a photo shows itself');
  await files.first().getByRole('button', { name: 'Remove a.png' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.fmrq-file').length === 1);
  await pick.setInputFiles([{ name: 'app.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') }]);
  assert.equal(await note.locator('span').innerText(), 'Add a photo, a video, a PDF or a text file.');
  assert.equal(await note.getByRole('button').count(), 0, 'nothing to try again');
  await page.evaluate(() => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(21 * 1048576)], 'long.mp4', { type: 'video/mp4' }));
    document.querySelector('.fmrq').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  assert.equal(await note.locator('span').innerText(), 'Each file can be up to 20 MB.');
  assert.equal(await files.count(), 1);
  await page.evaluate(() => {
    const data = new DataTransfer(); data.items.add(new File(['one line'], 'notes.txt', { type: 'text/plain' }));
    document.querySelector('.fmrq textarea').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  assert.equal(await files.count(), 2, 'a pasted file is added');
  await pick.setInputFiles([photo('b.png'), photo('c.png'), photo('d.png'), photo('e.png')]);
  assert.equal(await note.locator('span').innerText(), 'You can add up to 5 files.');
  assert.equal(await files.count(), 5);
  await page.waitForFunction(() => document.querySelectorAll('.fmrq-file[data-state="ready"]').length === 5);
  await send.click(); await gone(page);
  assert.equal(sent[0].input.media_ids.length, 5); assert.equal(uploads.length, 6);
  assert.ok(!sent[0].input.media_ids.includes(undefined));
});

test('a file that does not upload says so, and is tried again without the rest', async (t) => {
  const { page, sent, uploads, open, box, send, note } = await start(t, { answers: { upload: (n) => (n === 2 ? { status: 500, json: {} } : null) } });
  await open(); await box.fill('Two photos');
  await page.locator('.fmrq [data-files]').setInputFiles([photo('a.png')]);
  await page.locator('.fmrq-file[data-state="ready"]').waitFor();
  await page.locator('.fmrq [data-files]').setInputFiles([photo('b.png')]);
  await note.waitFor();
  assert.equal(await note.locator('span').innerText(), 'A file did not upload.');
  assert.equal(await page.locator('.fmrq-file[data-state="failed"]').count(), 1);
  await note.getByRole('button').click();
  await page.waitForFunction(() => document.querySelectorAll('.fmrq-file[data-state="ready"]').length === 2);
  assert.equal(await note.count(), 0); assert.equal(uploads.length, 3);
  await send.click(); await gone(page);
  assert.deepEqual(sent[0].input.media_ids, ['media_1', 'media_3']);
});

test('Send waits for a file that is still on its way', async (t) => {
  let let_go; const held = new Promise((resolve) => { let_go = resolve; });
  const { page, sent, open, box, send } = await start(t, { answers: { upload: () => held } });
  await open(); await box.fill('With a photo');
  await page.locator('.fmrq [data-files]').setInputFiles([photo()]);
  await send.click(); await page.locator('.fmrq.is-busy').waitFor();
  assert.equal(await send.isDisabled(), true); assert.equal(sent.length, 0);
  let_go(null); await gone(page);
  assert.deepEqual(sent[0].input.media_ids, ['media_1']);
});

test('closing it keeps the words, the kind and the files; each place has its own', async (t) => {
  const { page, open, mount, box, files } = await start(t);
  await open(); await box.fill('Half a thought'); await page.locator(`.fmrq [data-type="${inOrder[1].id}"]`).click();
  await page.locator('.fmrq [data-files]').setInputFiles([photo()]); await page.locator('.fmrq-file[data-state="ready"]').waitFor();
  await page.locator('#elsewhere').click(); await gone(page);
  assert.equal(await page.evaluate(() => window.result), null, 'closed without sending');
  await mount(); assert.equal(await box.inputValue(), '', 'Help has its own words'); await page.evaluate(() => form.destroy());
  await open();
  assert.equal(await box.inputValue(), 'Half a thought'); assert.equal(await files.count(), 1);
  assert.equal(await page.locator('.fmrq [aria-checked="true"]').getAttribute('data-type'), inOrder[1].id);
  // The same button closes it.
  await page.evaluate(() => FirstMateRequests.open({ anchor: document.getElementById('opener'), place: 'settings' })); await gone(page);
});

test('a card in a conversation is its own request: filled in, reported as it changes, and it stays on Sent', async (t) => {
  const { page, sent, mount, box, send } = await start(t);
  await mount({ place: 'assistant', type: inOrder[1].id, text: 'Invoices skip tax', title: 'Tax on invoices', media_ids: ['media_7'], context: { app: 'portal.financials', draft_id: 'draft_4' } });
  assert.deepEqual(await page.evaluate(() => form.value()), { type: inOrder[1].id, text: 'Invoices skip tax', title: 'Tax on invoices', media_ids: ['media_7'] });
  await box.fill('Invoices skip tax on labor');
  assert.equal((await page.evaluate(() => changes.at(-1))).text, 'Invoices skip tax on labor');
  await send.click(); await page.locator('.fmrq.is-sent').waitFor(); await page.waitForTimeout(1800);
  assert.equal(await page.locator('.fmrq.is-sent').count(), 1);
  const { context, ...says } = sent[0].input;
  assert.deepEqual(says, { type: inOrder[1].id, text: 'Invoices skip tax on labor', title: 'Tax on invoices', media_ids: ['media_7'] });
  assert.equal(context.app, 'portal.financials'); assert.equal(context.place, 'assistant');
  assert.equal(context.draft_id, 'draft_4', 'what the host adds goes along');
  assert.deepEqual(await page.evaluate(() => told), [[{ id: 'req_1', type: inOrder[1].id }, true]], 'told at once, with what the server answered');
});

test('the keyboard alone: focus goes in, round and back out', async (t) => {
  const { page, sent, open } = await start(t);
  const at = () => page.evaluate(() => { const node = document.activeElement; return node.dataset.type || node.tagName + (node.matches('[data-attach]') ? ':attach' : node.matches('.fmrq-send') ? ':send' : node.id ? '#' + node.id : ''); });
  await page.locator('#opener').focus(); await open();
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await page.keyboard.type('Typed only');
  await page.keyboard.press('Tab'); assert.equal(await at(), 'BUTTON:attach');
  await page.keyboard.press('Tab'); assert.equal(await at(), 'BUTTON:send');
  await page.keyboard.press('Tab'); assert.equal(await at(), inOrder[0].id);
  await page.keyboard.press('ArrowRight'); assert.equal(await at(), inOrder[1].id);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); assert.equal(await at(), inOrder.at(-1).id);
  await page.keyboard.press('Shift+Tab'); assert.equal(await at(), 'BUTTON:send');
  await page.keyboard.press('Escape'); await gone(page); assert.equal(await at(), 'BUTTON#opener');
  assert.equal(sent.length, 0);
  await open(); await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await page.keyboard.press('Control+Enter'); await gone(page);
  assert.equal(sent[0].input.text, 'Typed only'); assert.equal(sent[0].input.type, inOrder.at(-1).id);
  assert.equal(await at(), 'BUTTON#opener');
});

test('closed while it sends, it still says how it went', async (t) => {
  let let_go; const held = new Promise((resolve) => { let_go = resolve; });
  const { page, open, box, send } = await start(t, { answers: { send: (n) => (n === 1 ? held : null) } });
  await open(); await box.fill('Quick one'); await send.click(); await page.locator('.fmrq.is-busy').waitFor();
  await page.keyboard.press('Escape'); await gone(page);
  let_go({ status: 500, json: {} });
  await page.waitForFunction(() => toasts.length === 1);
  assert.equal((await page.evaluate(() => toasts[0]))[0], 'It was not sent.');
  await open(); assert.equal(await box.inputValue(), 'Quick one', 'and nothing is lost');
});

test('nothing runs over its edge at 280, 390 and 1200 px, in place or in the panel', async (t) => {
  for (const width of [280, 390, 1200]) {
    const { page, open, mount, box } = await start(t, { width, answers: { send: () => ({ status: 500, json: {} }) } });
    const fits = async (where) => {
      const state = await page.evaluate(() => {
        const form = document.querySelector('.fmrq'), edge = form.getBoundingClientRect();
        const out = [...form.querySelectorAll('button,textarea,.fmrq-thumbnail,.fmrq-note.is-on span')].filter((node) => { const r = node.getBoundingClientRect(); return r.width && (r.left < edge.left - 1 || r.right > edge.right + 1); });
        return { page: document.documentElement.scrollWidth <= innerWidth, left: edge.left >= 0, right: edge.right <= innerWidth, bottom: form.closest('.fmrq-panel') ? form.closest('.fmrq-panel').getBoundingClientRect().bottom <= innerHeight : true, out: out.map((node) => node.className || node.dataset.type), cut: [...form.querySelectorAll('.fmrq-types button')].filter((node) => node.scrollWidth > node.clientWidth + 1).length };
      });
      assert.deepEqual(state, { page: true, left: true, right: true, bottom: true, out: [], cut: 0 }, `${where} at ${width}`);
    };
    await mount(); await fits('empty');
    await box.fill('Averyveryverylongwordwithoutanyspaces'.repeat(6) + '\nand\nmore\nlines');
    await page.locator('.fmrq [data-files]').setInputFiles(['a', 'b', 'c', 'd', 'e'].map((name) => photo(`${name}.png`)));
    await page.waitForFunction(() => document.querySelectorAll('.fmrq-file[data-state="ready"]').length === 5);
    await page.locator('.fmrq-send').click(); await page.locator('.fmrq-note.is-on').waitFor(); await page.waitForTimeout(300); await fits('full');
    await page.evaluate(() => form.destroy());
    await open(); await page.waitForTimeout(300); await fits('panel');
  }
});

test('the form is not on the page until someone reaches for it', async (t) => {
  const { page, loaded, sent } = await start(t, { load: false });
  await page.evaluate(() => { window.FirstMateEmbeddableApps = { ensureFiles: async (files) => { for (const file of files) await new Promise((done, fail) => { const tag = document.createElement('script'); tag.src = file; tag.onload = done; tag.onerror = fail; document.head.append(tag); }); } }; });
  await page.addScriptTag({ url: '/libraries/apps/help/app.js' });
  const ours = () => loaded.filter((path) => path.startsWith(FORM)).length;
  assert.equal(ours(), 0);
  await page.evaluate(() => { document.getElementById('opener').onclick = (event) => FirstMateHelp.toggle(event.currentTarget); });
  await page.locator('#opener').click();
  await page.locator('#fmHelpPopup .fmrq textarea').waitFor();
  assert.equal(ours(), 2, 'its script and its stylesheet, once');
  await page.locator('#fmHelpPopup .fmrq textarea').fill('Where is my report?');
  await page.locator(`#fmHelpPopup [data-type="${inOrder.at(-1).id}"]`).click();
  await page.locator('#fmHelpPopup .fmrq-send').click(); await page.locator('.fmrq.is-sent').waitFor();
  assert.equal(sent[0].input.context.place, 'help');
  assert.equal(ours(), 2);
});
