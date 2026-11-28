// Wave 0: AppChrome.header and .tabStrip drawn by AppSlots, against the frozen pre-slots app-chrome.js.
// Run: node --import tsx --test tests/slots-migration-appchrome-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { SLOT_HANDLERS } from '../platform/slots/handlers.ts';
import { compareImages } from '../../../tools/slots/compare-screenshots.mjs';
import { ADDED, LIBRARY_BUNDLE, MOBILE_UA, WIDTHS, appCode, appFiles, between, browser, canonical, compareShots, declaredBy, fixture, fixtureContext, keep, libraries, mountTemplateApp, once, outFolder, proveBehaviour, provePixels, publicDir, read, registeredBy, repo, routeFixturePage, settle, slotIds, useBrowser } from './helpers/slots-migration.mjs';

useBrowser();

// ---- Wave 0: AppChrome.header and .tabStrip drawn by AppSlots ------------------------------------------------------
// Partners, Financials, Payroll, Communications and channels' wrapper draw their header through AppChrome. The header,
// its strip and their CSS are now the slot library's `app_header` and `tab_strip` renderers; AppChrome forwards. The
// "before" is app-chrome.js as it was before slots (fixtures/slots/app-chrome-before.js, frozen); each app's header,
// with the arguments the app passes, is drawn by both, at the recipe's widths, and must be the same markup and pixels.
// Files are read inside the tests: a top-level await after the first test() keeps node:test from finishing.
const chromeFiles = once(async () => {
  const [before, after, slots, embeddable] = await Promise.all([readFile(new URL('./fixtures/slots/app-chrome-before.js', import.meta.url), 'utf8'),
    ...['libraries/app-runtime/app-chrome.js', 'libraries/app-runtime/app-slots.js', 'libraries/app-runtime/firstmate-embeddable-apps.js'].map(read)]);
  return { before, after, slots, embeddable };
});
const CHROME_APPS = {
  partners: (C) => C.header({ title: 'Partners', icon: 'fa-handshake', subtitle: 'Your connected organizations',
    tabs: `<nav class="app-tabs" aria-label="Partner workspace">${['Partners', 'Invitations', 'Sharing', 'Work', 'Documents', 'Payments'].map((t, i) => `<button type="button" data-partner-action="view" aria-current="${i ? 'false' : 'page'}">${t}</button>`).join('')}</nav>`,
    actions: '<button type="button" class="btn primary" data-partner-action="invite">Add partner</button><details class="partner-more"><summary class="btn" aria-label="More partner options"><i class="fas fa-ellipsis" aria-hidden="true"></i></summary></details>' }),
  financials: (C) => C.header({ title: 'Financials', icon: 'fa-chart-line', strip: C.tabStrip({ label: 'Financials', attribute: 'data-fn-view', selected: 'projects',
    items: [{ id: 'projects', title: 'Profitability', short: 'Profit', icon: 'fa-chart-line' }, { id: 'receipts', title: 'Receipts', icon: 'fa-receipt' }, { id: 'cashflow', title: 'Cash flow', short: 'Cash', icon: 'fa-money-bill-trend-up' }, { id: 'disputes', title: 'Disputes', icon: 'fa-scale-balanced' }, { id: 'settings', title: 'Settings', icon: 'fa-gear' }] }) }),
  financials_layout: (C) => C.header({ title: 'Financials', icon: 'fa-chart-line', actions: '<button data-app-layout-open="financials">App layout</button>' }),
  payroll: (C) => C.header({ title: 'Payroll', icon: 'fa-money-check-dollar',
    tabs: `<nav class="app-tabs" aria-label="Payroll">${['Pay runs', 'Approvals', 'Earnings', 'Timesheets', 'Reports'].map((t, i) => `<button type="button" data-payroll-view="v${i}" aria-current="${i ? 'false' : 'page'}">${t}</button>`).join('')}</nav>` }),
  communications: (C) => C.header({ title: 'Communications', icon: 'fa-comments', strip: C.tabStrip({ label: 'Communications', attribute: 'data-view', selected: 'inbox',
    items: [{ id: 'inbox', title: 'Inbox', icon: 'fa-inbox' }, { id: 'center', title: 'Call center', short: 'Calls', icon: 'fa-headset' }, { id: 'scripts', title: 'Call scripts', short: 'Scripts', icon: 'fa-file-lines' }, { id: 'lists', title: 'Call lists', short: 'Lists', icon: 'fa-list' }, { id: 'setup', title: 'Settings', icon: 'fa-gear', attribute: 'data-view' }] }) }),
  call_scripts: (C) => C.header({ title: 'Call scripts', icon: 'fa-file-lines', actions: '<button type="button" data-view="setup" aria-label="Communications settings" title="Communications settings"><i class="fas fa-gear" aria-hidden="true"></i></button>' }),
  channels: (C) => C.header({ title: 'Channels', icon: 'fa-hashtag', subtitle: 'Team conversations', row: C.tabStrip({ label: 'Channels', attribute: 'data-channel-view', selected: 'all', items: [{ id: 'all', title: 'All channels', short: 'All', icon: 'fa-hashtag' }, { id: 'mine', title: 'My channels', short: 'Mine', icon: 'fa-user' }] }) })
};
async function chromePage({ after, width, app }){
  const { context, page, errors, size } = await fixtureContext(width, '<div id="host"><main id="app"></main></div>', 'html,body{margin:0;font:14px Arial,sans-serif;background:#f0f2f5}#host{box-sizing:border-box}');
  if (size.panelWidth) await page.evaluate((w) => { document.getElementById('host').style.width = `${w}px`; }, size.panelWidth);
  const files = await chromeFiles();
  await page.addScriptTag({ content: files.embeddable });
  await page.addScriptTag({ content: after ? files.after : files.before });
  if (after) await page.addScriptTag({ content: files.slots });
  await page.evaluate((source) => { document.getElementById('app').innerHTML = (0, eval)(`(${source})`)(window.AppChrome); }, CHROME_APPS[app].toString());
  await settle(page);
  return { context, page, errors };
}
test('Wave 0: every AppChrome app header and tab strip is the same markup and pixels drawn by AppSlots', async () => {
  const folder = await outFolder('appchrome');
  const report = [];
  for (const app of Object.keys(CHROME_APPS)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await chromePage({ after: false, width, app });
      const after = await chromePage({ after: true, width, app });
      try {
        assert.deepEqual(after.errors, [], `${app}/${width}`);
        const markup = (page) => page.evaluate(() => document.getElementById('app').innerHTML);
        assert.equal(await markup(after.page), await markup(before.page), `${app}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: '#app', folder, name: `${app}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});
