import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Payroll settings with the assistant beside them (docs/architecture/payroll-app.md, "Settings", GP-743): the window's
// header has its icon, the settings are there at once with the assistant's side kept free, they move into the flow
// player as they are, and they have the whole window wherever the assistant is not to be had.
const library = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');

async function open(page, { flow = true, assistant = true, delay = 0 } = {}){
  await page.goto('https://settings.test/');
  await page.evaluate(({ flow, assistant, delay }) => {
    window.__APP = { userOrgId:'org', userId:'owner' };
    window.PlatformAPI = { publication:{ invoke:async () => ({ value:{ roles:[], users:[], resource_groups:[], connections:[] } }) } };
    window.PayrollAPI = {
      schedules:{ list:async () => ({ schedules:[{ id:'weekly', name:'Weekly', status:'active', revision:1, recurrence:{ frequency:'weekly', weekday:5 }, earning_kinds:['*'] }] }) },
      pay:{ default:async () => ({ subject:{ type:'organization', id:'org' }, revision:1, entries:[], schedules:[] }), ruleSources:async () => [], vocabulary:async () => ({ operators:[], parameter_types:[], earning_kinds:[], schedule_earning_kinds:[], periods:[], labels:{} }), rules:async () => [], plans:async () => [] }
    };
    window.Portal = { can:(id) => id !== 'apps.assistant' || assistant };
    window.PlatformAssistant = { workspace:() => null };
    window.FirstMateEmbeddableApps = { escapeHtml:(value) => String(value ?? '').replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`) };
    window.opened = [];
    window.FirstMateAgenticFlow = {
      preload:(org, id) => new Promise((resolve) => setTimeout(() => resolve(flow ? { id } : null), delay)),
      open(host, options){
        const frame = document.createElement('div'); frame.className = 'fmaf';
        frame.innerHTML = '<div class="fmaf-pane"></div><aside>Ask, or change something…</aside>';
        host.append(frame);
        const pane = options.widgets.settings.mount(frame.querySelector('.fmaf-pane'));
        opened.push({ options, pane, closed:false }); const at = opened.length - 1;
        return { back:() => false, close(){ opened[at].closed = true; frame.remove(); } };
      }
    };
  }, { flow, assistant, delay });
  for (const file of ['platform-ui/platform-ui.js', 'app-runtime/app-chrome.js', 'apps/people/people-kit.js', 'apps/payroll/core.js', 'apps/settings/payroll.js']) await page.addScriptTag({ url:`https://settings.test/libraries/${file}` });
  await page.evaluate(() => {
    window.modal = AppChrome.settingsModal({ id:'payroll-settings', title:'Payroll settings', icon:'fa-money-check-dollar', render:(body) => (window.settings = FirstMatePayrollSettings.open(body, { orgId:'org', className:'pp fmp-settings', routed:false, embedded:true })) });
  });
  await page.locator('[data-payroll-settings-host]').getByText('Pay schedules').waitFor();
}

test('Payroll settings open with the assistant beside them, and alone without it', async () => {
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    const page = await browser.newPage({ viewport:{ width:1280, height:900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://settings.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType:pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body:await library(pathname.slice('/libraries/'.length)) });
      return route.fulfill({ contentType:'text/html', body:'<meta charset="utf-8"><style>body{font-family:Arial;margin:20px}</style>' });
    });

    // The settings do not wait for the assistant.
    await open(page, { delay:1200 });
    assert.equal(await page.locator('.fm-settings-modal .fa-money-check-dollar').count(), 1, 'the header has its icon');
    assert.equal(await page.locator('.fmp-set-beside.waiting').count(), 1, 'its side is kept free');
    assert.equal(await page.evaluate(() => opened.length), 0);
    await page.evaluate(() => { document.querySelector('[data-payroll-settings-host]').kept = true; });
    await page.waitForFunction(() => opened.length === 1);
    assert.equal(await page.locator('.fmp-set-beside.waiting').count(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('.fmaf-pane [data-payroll-settings-host]')?.kept === true), true, 'the same settings, moved');
    const asked = await page.evaluate(() => { const { flowId, orgId, open, paneFirst } = opened[0].options; return { flowId, orgId, open, paneFirst, context:opened[0].options.getContext() }; });
    assert.deepEqual([asked.flowId, asked.orgId, asked.open, asked.paneFirst], ['payroll_settings', 'org', 'settings', true]);
    assert.ok(asked.context.settings_tab, 'the assistant is told which place is open');
    // What the assistant changed is read again, here and in Payroll under the window.
    assert.equal(await page.evaluate(() => { let heard = 0; addEventListener('fm:payroll:updated', () => { heard += 1; }); opened[0].options.onReply({}); return heard; }), 1);
    await page.evaluate(() => modal.close());
    await page.waitForFunction(() => !document.querySelector('.fm-settings-modal') && opened[0].closed);

    // No assistant for this person, no flow in this place, or one that fails: the settings have the whole window.
    for (const without of [{ assistant:false }, { flow:false }]) {
      await open(page, without);
      await page.waitForFunction(() => !document.querySelector('.fmp-set-beside.waiting'));
      assert.equal(await page.evaluate(() => opened.length), 0);
      assert.equal(await page.locator('[data-payroll-settings-host]').count(), 1);
    }
    await open(page);
    await page.waitForFunction(() => opened.length === 1);
    await page.evaluate(() => opened[0].options.onError(new Error('gone')));
    assert.equal(await page.locator('.fmaf').count(), 0);
    assert.equal(await page.locator('[data-payroll-settings-host]').getByText('Pay schedules').isVisible(), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
