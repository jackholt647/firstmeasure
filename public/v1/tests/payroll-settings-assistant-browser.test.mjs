import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Payroll settings with the assistant beside them (docs/architecture/payroll-app.md, "Settings", GP-743): the window's
// header has its icon, the settings are there at once with the assistant's side kept free, they move into the flow
// player as they are, and they have the whole window wherever the assistant is not to be had.
const library = (file) => readFile(new URL(`../../libraries/${file}`, import.meta.url), 'utf8');

async function open(page, { flow = true, assistant = true, delay = 0, stub = false } = {}){
  await page.goto('https://settings.test/');
  await page.evaluate(({ flow, assistant, delay }) => {
    window.__APP = { userOrgId:'org', userId:'owner' };
    window.PlatformAPI = { publication:{ invoke:async () => ({ value:{ roles:[], users:[], resource_groups:[], connections:[] } }) } };
    window.PayrollAPI = {
      schedules:{ list:async () => ({ schedules:[{ id:'weekly', name:'Weekly', status:'active', revision:1, recurrence:{ frequency:'weekly', weekday:5 }, earning_kinds:['*'] }] }) },
      pay:{ default:async () => ({ subject:{ type:'organization', id:'org' }, revision:1, entries:[], schedules:[] }), ruleSources:async () => [], vocabulary:async () => ({ operators:[], parameter_types:[], earning_kinds:[], schedule_earning_kinds:[], periods:[], labels:{} }), rules:async () => [], plans:async () => [] }
    };
    window.Portal = { currentUser:{ id:'owner', permissions:{ manage_payroll:true, manage_company_settings:true } }, can:(id) => id !== 'apps.assistant' || assistant };
    window.PlatformAssistant = { workspace:() => null };
    window.FirstMateEmbeddableApps = { escapeHtml:(value) => String(value ?? '').replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`) };
    window.opened = [];
    window.FirstMateAgenticFlow = {
      preload:(org, id) => new Promise((resolve) => setTimeout(() => resolve(flow ? { id } : null), delay)),
      open(host, options){
        const frame = document.createElement('div'); frame.className = 'fmaf';
        frame.innerHTML = '<div class="fmaf-pane"></div><aside>Ask, or change something…</aside>';
        host.append(frame);
        const pane = options.widgets.settings.mount(frame.querySelector('.fmaf-pane'), { widget:{ config:{ suggestions:{ who:['Give someone a raise'], plans:['Add a plan'], pay:['Give {name} a $2 raise'], filled:['Save it'] } } } });
        opened.push({ options, pane, closed:false }); const at = opened.length - 1;
        return { back:() => false, show(){}, suggest(words){ window.offered = words; }, close(){ opened[at].closed = true; frame.remove(); } };
      }
    };
  }, { flow, assistant, delay });
  for (const file of ['platform-ui/platform-ui.js', 'app-runtime/app-chrome.js', 'apps/people/people-kit.js', 'apps/people/slots.js', 'apps/people/compensation-panel.js', 'apps/payroll/core.js', 'apps/settings/payroll.js']) await page.addScriptTag({ url:`https://settings.test/libraries/${file}` });
  if (stub) await page.evaluate(() => window.settingsStub());
  await page.evaluate(() => {
    window.modal = AppChrome.settingsModal({ id:'payroll-settings', title:'Payroll settings', icon:'fa-money-check-dollar', render:(body) => (window.settings = FirstMatePayrollSettings.open(body, { orgId:'org', className:'pp fmp-settings', routed:false, embedded:true })) });
  });
  await page.locator('[data-payroll-settings-host] [data-pay-section="who"]').waitFor();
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
    assert.equal(await page.locator('[data-payroll-settings-host]').locator('[data-pay-section="who"]').isVisible(), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// What the assistant fills in (payroll_settings_fill) is on screen in the form, unsaved and pointed at; the page says
// before and after in words, and once it is saved, by either of them, the form closes over the list with the new figure.
test('Payroll settings show who is paid what, and the assistant opens and fills a form there without saving', async () => {
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    const page = await browser.newPage({ viewport:{ width:1360, height:900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://settings.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType:pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body:await library(pathname.slice('/libraries/'.length)) });
      return route.fulfill({ contentType:'text/html', body:'<meta charset="utf-8"><style>body{font-family:Arial;margin:20px}</style>' });
    });
    await page.addInitScript(() => {
      const user = (id) => ({ type:'organization_user', id });
      const hourly = { id:'hourly', name:'Hourly', status:'active', revision:1, versions:[{ version:'1', effective_from:'2026-01-01', definition:{ grain:'period', period:'week', kind:'hourly', inputs:{}, code:'return 0;', parameters:{ rate_cents:{ label:'Hourly rate', type:'cents' }, overtime_after_hours:{ label:'Weekly hours before overtime', type:'number', default:40 } } } }] };
      const crew = { type:'role', id:'crew' }, usual = { source:{ ...crew, name:'Crew' }, entries:[{ id:'e1', kind:'add', rule_id:'hourly', params:{ rate_cents:2400 }, effective_from:'2026-01-01' }] };
      window.db = { saved:[], own:{ ana:[], ben:[] }, revision:{ ana:0, ben:0 } };
      const rate = (id) => db.own[id][0]?.params.rate_cents || 2400;
      const line = (id) => ({ rule_id:'hourly', name:'Hourly', kind:'hourly', params:{ rate_cents:rate(id) }, own:!!db.own[id].length, missing:[], source:db.own[id].length ? null : usual.source });
      const name = { ana:'Ana Ames', ben:'Ben Bell' };
      const setup = (id) => ({ payee:user(id), payee_name:name[id], entries:db.own[id], schedules:[], distribution:[], revision:db.revision[id], layers:[usual, { source:null, entries:db.own[id] }] });
      window.settingsStub = () => {
        const person = (id) => ({ payee:{ ...user(id), name:name[id] }, group:{ ...crew, name:'Crew' }, pay:[line(id)], plan_ids:[], other_schedules:[], shared:'', schedule:{ id:'weekly', name:'Weekly' }, next_pay_date:'', earned_cents:40000, gaps:id === 'ben' ? [{ kind:'schedule' }] : [] });
        const overview = () => ({ as_of:'2026-06-01', earned_from:'2026-05-02', currency:'USD', people:['ana', 'ben'].map(person), groups:[{ id:'role:crew', subject:{ ...crew, name:'Crew' }, payees:['organization_user:ana', 'organization_user:ben'], earned_cents:80000 }], defaults:[{ subject:{ ...crew, name:'Crew' }, pay:[line('ben')] }], schedules:[{ id:'weekly', name:'Weekly', payees:['organization_user:ana', 'organization_user:ben'] }], plans:[], rules:[{ id:'hourly', payees:['organization_user:ana', 'organization_user:ben'], earned_cents:80000 }], counts:{ people:2, paid:2, with_gaps:1 } });
        PayrollAPI.published = { read:async (_org, what) => structuredClone(what === 'pay_overview' ? overview() : what === 'directory' ? { users:[{ id:'ana', name:name.ana }, { id:'ben', name:name.ben }], resource_groups:[], connections:[] } : null), invoke:async () => ({}) };
        PayrollAPI.pay.vocabulary = async () => ({ operators:[], parameter_types:['cents', 'number', 'basis_points', 'text', 'boolean'], earning_kinds:['hourly'], schedule_earning_kinds:['*', 'hourly'], periods:['week'], labels:{} });
        PayrollAPI.pay.rules = async () => [structuredClone(hourly)];
        PayrollAPI.pay.splitRules = async () => [];
        PayrollAPI.pay.unresolved = async () => [];
        PayrollAPI.pay.setups = async () => ['ana', 'ben'].filter((id) => db.own[id].length).map((id) => structuredClone(setup(id)));
        PayrollAPI.pay.setup = async (_org, payee) => structuredClone(setup(payee.id));
        PayrollAPI.pay.previewSetup = async () => ({ payee_count:1, difference_count:0, change_cents:0, payees:[], differences:[], unresolved:[] });
        PayrollAPI.pay.saveSetup = async (_org, payload) => { db.saved.push(structuredClone(payload)); db.own[payload.payee.id] = payload.entries; db.revision[payload.payee.id] += 1; return structuredClone(setup(payload.payee.id)); };
      };
    });
    await open(page, { stub:true });
    await page.waitForFunction(() => opened.length === 1);
    const host = page.locator('[data-payroll-settings-host]'), ana = host.locator('[data-pay-of="organization_user:ana"]').first();
    await ana.filter({ hasText:'/hr' }).waitFor();
    assert.match(await ana.innerText(), /Ana Ames[\s\S]*\$24\/hr/, 'who is paid what is the first thing there');
    assert.match(await host.locator('[data-pay-section="who"]').innerText(), /1/, 'and how many are missing something');

    await page.evaluate(() => opened[0].options.onReply({ data:{ renders:[{ type:'payroll_settings_draft', open:'pay', id:'organization_user:ana', values:{ rules:[{ rule_id:'hourly', params:{ rate_cents:2600 } }] }, note:'Ana to $26 an hour' }], suggested_replies:['Save the raise'] } }));
    const amount = host.locator('[data-comp-rule="hourly"] [data-comp-param="rate_cents"]');
    await page.waitForFunction(() => document.querySelector('[data-comp-rule="hourly"] [data-comp-param="rate_cents"]')?.value === '26');
    assert.match(await host.locator('[data-pay-diff]').first().innerText(), /\$24\/hr[\s\S]*\$26\/hr/);
    const told = await page.evaluate(() => opened[0].options.getContext());
    assert.deepEqual([told.settings_fill, told.settings_open, told.settings_open_id, told.unsaved_changes, told.filled_by_assistant], [true, 'pay', 'organization_user:ana', true, true]);
    assert.deepEqual(await page.evaluate(() => db.saved), [], 'nothing is saved by filling it in');
    assert.equal(await page.evaluate(() => window.offered), undefined, 'the reply that filled it in has its own suggestions');

    await host.locator('[data-pay-save],button[type="submit"]').filter({ visible:true }).first().click();
    await amount.waitFor({ state:'detached' });
    const [saved] = await page.evaluate(() => db.saved);
    assert.deepEqual(saved.entries.map(({ kind, rule_id, params }) => ({ kind, rule_id, params })), [{ kind:'override', rule_id:'hourly', params:{ rate_cents:2600 } }]);
    await page.waitForFunction(() => /\$26\/hr/.test(document.querySelector('[data-pay-of="organization_user:ana"]')?.innerText || ''));

    // What is offered follows what is open: a place, someone's pay, and for what a reply filled in without a word, saving it.
    await host.locator('[data-pay-section="plans"]').click();
    await page.waitForFunction(() => window.offered?.[0] === 'Add a plan');
    await host.locator('[data-pay-section="who"]').click();
    await ana.click();
    await page.waitForFunction(() => window.offered?.[0] === 'Give Ana a $2 raise');
    await amount.waitFor();
    await host.locator('[data-pay-close]').first().click();
    await amount.waitFor({ state:'detached' });

    // Filled in again and saved by the assistant itself: the form it filled is done with.
    await page.evaluate(() => opened[0].options.onReply({ data:{ renders:[{ type:'payroll_settings_draft', open:'pay', id:'organization_user:ben', values:{ rules:[{ rule_id:'hourly', params:{ rate_cents:2500 } }] } }] } }));
    await page.waitForFunction(() => document.querySelector('[data-comp-rule="hourly"] [data-comp-param="rate_cents"]')?.value === '25');
    assert.deepEqual(await page.evaluate(() => window.offered), ['Save it']);
    await page.evaluate(() => { db.own.ben = [{ kind:'override', rule_id:'hourly', params:{ rate_cents:2500 }, effective_from:'2026-06-01' }]; db.revision.ben = 1; opened[0].options.onReply({}); });
    await amount.waitFor({ state:'detached' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
