// GP-691: an amount still due that can be paid online keeps one square beside the amount. Printed, in the template
// editor and in its preview it is a QR code; online (the portal) it is a Pay button of exactly the same size, so the box
// is the same size in every version and the template shows the spacing the customer gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const lib = (name) => readFile(new URL('../../libraries/' + name, import.meta.url), 'utf8');
const pay = (look) => ({ id: 'pay', type: 'widget', frame: { x: 0, y: 0, w: 260, h: 120, layout: 'flow' }, anchor: 'flow', visible: true, props: { widget: 'doc.pay_now@1', config: { amount_label: 'Final payment', look } } });

test('the amount due is the same size with its QR code and with its Pay button, in every look', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div id="hosts" style="width:600px"></div>');
    for (const name of ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-renderer/firstmate-doc-renderer.js']) await page.addScriptTag({ content: await lib(name) });
    const result = await page.evaluate(async (looks) => {
      const out = {};
      const data = { pay: { amount_due_cents: 1357850, label: 'Final payment', currency: 'USD', portal_url: 'https://example.com/d/abc' } };
      const ways = {
        printed: { mode: 'static', widgetContext: { api: { portalUrl: 'https://example.com/d/abc' } } },
        portal: { mode: 'interactive', widgetContext: { api: { portalUrl: 'https://example.com/d/abc', openPayment: () => {} } } },
        // The template editor: no document yet, so no portal link and no checkout; the code still shows.
        editor: { mode: 'interactive', widgetData: {}, widgetContext: { authoring: true, preview: true, api: {} } }
      };
      for (const look of looks) for (const [way, opts] of Object.entries(ways)) {
        const host = document.createElement('div'); document.querySelector('#hosts').appendChild(host);
        const doc = FMDocModel.createDocument({ kind: 'document' }); doc.pages[0].children = [JSON.parse(JSON.stringify(look))];
        await FMDocRenderer.render(host, { document: doc, widgetData: opts.widgetData || data, mode: opts.mode, widgetContext: opts.widgetContext });
        await new Promise((resolve) => setTimeout(resolve, 50));
        const box = host.querySelector('.fmdoc-pay-now'), slot = host.querySelector('.fmdoc-pay-now-slot');
        const r = box.getBoundingClientRect(), s = slot && slot.getBoundingClientRect();
        out[look.props.config.look + ':' + way] = { h: Math.round(r.height), w: Math.round(r.width), slot: s ? [Math.round(s.width), Math.round(s.height)] : null, qr: !!host.querySelector('.fmdoc-pay-now-slot svg') && !!host.querySelector('.fmdoc-pay-now-qr'), button: !!host.querySelector('button.fmdoc-pay-now-slot') };
      }
      return out;
    }, ['', 'plain', 'bold'].map(pay));
    for (const look of ['', 'plain', 'bold']) {
      const printed = result[look + ':printed'], portal = result[look + ':portal'], editor = result[look + ':editor'];
      assert.ok(printed.qr && !printed.button, `${look || 'card'}: printed carries the QR code`);
      assert.ok(editor.qr && !editor.button, `${look || 'card'}: the template editor shows the QR code`);
      assert.ok(portal.button && !portal.qr, `${look || 'card'}: online, a Pay button in its place`);
      assert.deepEqual(portal.slot, printed.slot, `${look || 'card'}: the button takes the code's square`);
      assert.equal(portal.h, printed.h, `${look || 'card'}: the box is as tall online as printed`);
      assert.equal(editor.h, printed.h, `${look || 'card'}: the template shows the printed height`);
    }
    if (process.env.PAY_NOW_SHOTS) await writeFile(process.env.PAY_NOW_SHOTS, await page.screenshot({ fullPage: true }));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
