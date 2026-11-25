// GP-226: a phone's modal setup sheet is as tall as its step (--gxs-fit, guided-setup.js fit()). The portal draws every
// scrollbar 12px wide, on a phone too, so a step that overflows for a moment is 12px narrower while it does. The step
// was measured without a bar: a line that wraps only beside one (the comms setup's email address) was left out, the
// sheet came out that line short and kept its bar, and it scrolled with half the screen free above it. The real player
// plays a step whose row fits the step's width only without a bar; the sheet must fit it with the bar showing as well.
// Playwright hides scrollbars in headless Chromium unless told not to.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const lib = (file) => readFile(new URL('../../libraries/' + file, import.meta.url), 'utf8');
const LIBS = ['navigation/portal-navigation.js', 'guided-experiences/guided-experiences.js', 'guided-experiences/guided-setup.js'];
const t = (key, text) => ({ key, text });
const setup = { id: 'test.fit', version: 1, kind: 'modal', scope: 'organization', title: t('gx_tf_title', 'Fit test'), tab: '', replayable: true,
  steps: [{ id: 'rows', widget: 'module', module: '/libraries/guided-experiences/test-fit-step.js', title: t('gx_tf_rows', 'Rows'), required: false }],
  completion: { action: null, screen: 'none', say: [], then: [] }, triggers: [], progress: null };
// Two boxes 6px narrower together than the step's content: side by side without a bar, one under the other beside one.
const MODULE = `export function mount(el){
  const room = el.clientWidth - 6;
  el.innerHTML = '<div style="height:520px"></div><div data-row style="display:flex;flex-wrap:wrap"><i style="display:block;width:' + Math.floor(room / 2) + 'px;height:40px"></i><i style="display:block;width:' + Math.ceil(room / 2) + 'px;height:40px"></i></div>';
  return { valid: () => true };
}`;
const page = `<!doctype html><html><head><style>body{margin:0;font:14px Arial}*{transition:none!important;animation:none!important}
  *::-webkit-scrollbar{width:12px;height:12px}</style></head><body>
  <script>window.__APP={userOrgId:'o',platformApiBase:'https://fm.test/v1/platform'};</script>
  ${LIBS.map((file) => `<script src="/libraries/${file}"></script>`).join('')}
  </body></html>`;

test('a phone setup sheet fits a step whose line wraps only beside the scrollbar', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const tab = await browser.newPage({ viewport: { width: 433, height: 870 } }), errors = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/libraries/guided-experiences/test-fit-step.js') return route.fulfill({ contentType: 'text/javascript', body: MODULE });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: page });
      if (url.pathname.endsWith('/experiences')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, experiences: [setup], reveals: [], faqs: null }) });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });
    await tab.goto('https://fm.test/portal/');
    await tab.evaluate(() => { FirstMateGuides.play('test.fit', { replay: true }); });
    await tab.waitForSelector('[data-row]');
    await tab.waitForTimeout(300);
    const fits = await tab.evaluate(() => {
      const pane = document.querySelector('[data-row]').closest('.gxs-step'), row = document.querySelector('[data-row]');
      const state = (overflowY) => { pane.style.overflowY = overflowY; const out = { wrapped: row.offsetHeight > 40, over: pane.scrollHeight - pane.clientHeight, bar: pane.offsetWidth - pane.clientWidth }; pane.style.overflowY = ''; return out; };
      return { sheet: Math.round(document.querySelector('.gxs-sheet').getBoundingClientRect().height), without: state('hidden'), beside: state('scroll') };
    });
    assert.deepEqual(errors, []);
    assert.equal(fits.beside.bar, 12, 'the step draws the portal\'s 12px scrollbar');
    assert.deepEqual([fits.without.wrapped, fits.beside.wrapped], [false, true], 'the row wraps only beside the scrollbar');
    assert.ok(fits.sheet < 858, `the sheet (${fits.sheet}px) is under the screen's cap`);
    assert.ok(fits.without.over <= 0, `without a scrollbar the step overflows by ${fits.without.over}px`);
    assert.ok(fits.beside.over <= 0, `beside a scrollbar the step overflows by ${fits.beside.over}px: the sheet would scroll for good`);
  } finally { await browser.close(); }
});
