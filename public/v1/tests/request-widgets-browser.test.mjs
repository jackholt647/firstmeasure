import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {chromium} from 'playwright-core';

// The request form in the assistant's conversation (docs/architecture/product-requests.md, "The assistant"), with a
// stand-in for the form itself: filled in, sent once, and sent for good.
const DRAFT = 'draft-0123456789abcdef';
const CONFIG = { draft_id:DRAFT, type:'idea', text:'Print a QR code on invoices.', title:'QR code on invoices', media_ids:['m1'], screen:'Financials', drafted_at:'2026-12-30T10:00:00.000Z' };
const types = { js:'text/javascript', json:'application/json' };

/** A page with the widget runtime. `sent` is what the server already has. */
async function open(browser, { sent = [], reducedMotion = 'no-preference', width = 420 } = {}) {
  const page = await browser.newPage({ viewport:{ width, height:800 }, reducedMotion }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://widgets.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType:'text/html', body:'<!doctype html><body style="margin:0"><div id=a></div><div id=b></div></body>' });
    return route.fulfill({ contentType:types[pathname.split('.').pop()] || 'text/plain', body:await readFile(new URL(`../..${pathname}`, import.meta.url)) }).catch(() => route.fulfill({ status:404, body:'' }));
  });
  await page.goto('https://widgets.test/');
  await page.evaluate((sent) => {
    window.__APP = { userOrgId:'org' }; window.sent = sent; window.mounts = []; window.reads = []; window.said = []; window.loads = 0;
    window.PlatformAPI = { publication:{ read:async (org, ref) => { reads.push(ref); if (window.offline) throw Error('offline'); return { status:'ready', value:structuredClone(window.sent.filter((row) => row.draft === ref.args.draft_id)) }; } } };
    const library = { mount(host, options) {
      const form = document.createElement('form'), words = document.createElement('textarea'), send = document.createElement('button');
      words.value = options.text; send.textContent = 'Send'; form.style.height = '200px'; form.append(words, send); host.append(form);
      const mounted = { options, destroyed:false }; mounts.push(mounted);
      words.oninput = () => options.onChange?.({ type:options.type, text:words.value });
      form.onsubmit = (event) => { event.preventDefault(); const row = { id:'req_1', type:options.type, text:words.value, source:'assistant', sent_at:'2026-12-30T10:05:00.000Z', attachments:1 }; window.sent.push({ ...row, draft:options.context.draft_id }); options.onSent(row); };
      return { destroy() { mounted.destroyed = true; form.remove(); }, value:() => ({}), focus() {} };
    } };
    // As on the real page: the form's file arrives when something first needs it.
    window.FirstMateHelp = { requests:async () => { loads++; window.FirstMateRequests = library; return library; } };
  }, sent);
  for (const file of ['runtime.js', 'request-widgets.js']) await page.addScriptTag({ url:`/libraries/platform-widgets/${file}` });
  const show = (id, config = CONFIG) => page.evaluate(([id, config]) => {
    window[`w_${id}`] = FirstMateWidgets.mount(document.getElementById(id), { id:'product-requests.form', version:'1', target:{ scope:'organization', organizationId:'org' }, config }, { surface:'assistant', onSelect:(value, detail) => said.push({ id, value, confirmed:detail.confirmed }) });
  }, [id, config]);
  return { page, errors, show };
}
const launch = () => chromium.launch(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:'chrome' });

test('a request the assistant wrote is checked, sent once, and stays sent', async () => {
  const browser = await launch();
  try {
    const { page, errors, show } = await open(browser);
    await show('a');
    await page.locator('#a textarea').waitFor();
    const { options } = await page.evaluate(() => mounts[0]);
    assert.deepEqual([options.place, options.type, options.text, options.title, options.media_ids], ['assistant', 'idea', CONFIG.text, CONFIG.title, ['m1']]);
    assert.deepEqual(options.context, { draft_id:DRAFT, screen:'Financials' }, 'the draft goes with it: that is what makes a second send the same request');
    assert.deepEqual(await page.evaluate(() => [reads[0].args, reads[0].export]), [{ draft_id:DRAFT }, 'sent']);

    // The assistant is told the words changed, not what they are, and nothing is said in the conversation.
    await page.locator('#a textarea').fill('Print a QR code on invoices and receipts.');
    await page.waitForFunction(() => said.at(-1)?.value?.edited === true);
    await page.getByRole('button', { name:'Send' }).click();
    const line = page.locator('#a .fmrw-line[data-state=sent]');
    await line.waitFor();
    assert.match(await line.innerText(), /Sent to FirstMate[\s\S]*Print a QR code on invoices and receipts\./);
    assert.equal(await page.getByRole('button', { name:'Send' }).count(), 0, 'nothing left to press');
    assert.equal(await page.evaluate(() => mounts[0].destroyed && document.activeElement.classList.contains('fmrw')), true, 'focus stays there');
    const said = await page.evaluate(() => window.said);
    assert.deepEqual(said.at(-1).value, { sent:true, edited:false });
    assert.ok(said.every((entry) => !entry.confirmed), 'sending the form sends no message to the assistant');
    // The same draft drawn again, as after a reload.
    await show('b');
    await page.locator('#b .fmrw-line[data-state=sent]').waitFor();
    assert.equal(await page.evaluate(() => mounts.length), 1, 'the form is not offered again');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('changed words replace the earlier form, and sending either way settles both', async () => {
  const browser = await launch();
  try {
    const { page, errors, show } = await open(browser, { reducedMotion:'reduce' });
    await show('a');
    await page.locator('#a textarea').waitFor();
    await show('b', { ...CONFIG, text:'Print a QR code on receipts too.', drafted_at:'2026-12-30T10:01:00.000Z' });
    await page.locator('#b textarea').waitFor();
    await page.locator('#a .fmrw-line[data-state=older]').waitFor();
    assert.equal(await page.locator('textarea').count(), 1, 'only the last wording can be sent');
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'reduced motion');
    // The assistant sent it, or another device did: the refresh that follows shows it.
    await page.evaluate((draft) => { sent.push({ draft, id:'req_1', type:'idea', text:'Print a QR code on receipts too.', sent_at:'2026-12-30T10:05:00.000Z', attachments:0 }); return w_b.refresh(); }, DRAFT);
    await page.locator('#b .fmrw-line[data-state=sent]').waitFor();
    assert.equal(await page.locator('.fmrw-line[data-state=sent]').count(), 1, 'said once, at the last wording');
    assert.equal(await page.locator('#a').innerText(), 'Changed below');
    assert.deepEqual(await page.evaluate(() => ['a', 'b'].map((id) => said.filter((entry) => entry.id === id).at(-1).value.sent)), [true, true], 'the assistant hears it from both');
    assert.equal(await page.locator('textarea').count(), 0);
    // Drawn again in order, as after a reload.
    await page.evaluate(() => { w_a.destroy(); w_b.destroy(); });
    await show('a'); await page.locator('#a .fmrw-line').waitFor();
    await show('b', { ...CONFIG, drafted_at:'2026-12-30T10:01:00.000Z' });
    await page.locator('#b .fmrw-line[data-state=sent]').waitFor();
    assert.equal(await page.locator('#a').innerText(), 'Changed below');
    await page.evaluate(() => { w_a.destroy(); w_b.destroy(); });
    assert.equal(await page.locator('.fmrw').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('no answer about what was sent still gives the form; no form says so; it fits from 280px', async () => {
  const browser = await launch();
  try {
    const { page, errors, show } = await open(browser, { width:280 });
    await page.evaluate(() => { window.offline = true; });
    await show('a', { ...CONFIG, text:`Print ${'averyveryverylongword'.repeat(8)} on invoices.` });
    await page.locator('#a textarea').waitFor();
    await page.getByRole('button', { name:'Send' }).click();
    await page.locator('#a .fmrw-line[data-state=sent]').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 280), 'long words wrap');
    await page.evaluate(() => { delete window.FirstMateRequests; window.FirstMateHelp = { requests:async () => { throw Error('gone'); } }; });
    await show('b', { ...CONFIG, draft_id:'draft-another-0123456789' });
    await page.getByText('This form is unavailable here.').waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
