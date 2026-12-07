// The project window's Money header (project.money.header.end, P37).
// Run: node --import tsx --test tests/slots-migration-money-browser.test.mjs   (in public/v1). Helpers and the recipe: tests/helpers/slots-migration.mjs.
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

// ---- The project window's Money header: project.money.header.end (P37) -------------------------------------------
const MONEY = {
  slot: 'project.money.header.end',
  files: appFiles('libraries/apps/money/project.js', ['cleanText', 'escapeHtml', 'titleText', 'term', 'workspaceText', 'settingsTitle', 'busyAttr', 'paymentsSetupPending', 'setUpPaymentsText', 'paymentsSetupPillHtml', 'paymentsSetupAlertHtml', 'toolbarHtml', 'css'],
    ['  function takePayment(event){', '  function bindShell(root){'], 'project.money.header.end'),
  exports: ['toolbarHtml', 'css', 'mountMoneySlot'],
  adopt: 'mountMoneySlot',
  compare: '.mn-toolbar',
  replaced: 'div',
  states: {
    manager: { manage: true },
    manager_payments_setup: { manage: true, setup: true },
    viewer: { manage: false }
  },
  setup: ({ spec }) => {
    window.rootWindow = window;
    window.state = { paymentIntakeConfig: spec.setup ? { key: 'org:p1', config: { ready: false, not_ready_reason: 'no_merchant_account' } } : null, receiptUploadInFlight: false };
    Object.assign(window, { canManageMoney: () => spec.manage, moneyMutationBusy: () => false, orgId: () => 'org', projectId: () => 'p1', canSetUpPayments: () => true,
      openModal: ({ type }) => window.calls.push(`modal:${type}`), startPaymentSetup: () => window.calls.push('setup'), rootNode: () => document.getElementById('root') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    root.innerHTML = `<div class="mn-app" data-money-root${panel ? ` style="width:${panel}px"` : ''}><div class="mn-shell" data-money-shell>${window.toolbarHtml()}</div></div>`;
  }
};

test('Money header (P37): the slot draws the same markup and pixels as the template, at every width and state', async () => {
  await provePixels(MONEY);
});

test('Money header (P37): who sees what is unchanged; an overlay adds before the gear and relabels; clicks reach the app', async () => {
  // The receipt file input is there and hidden, as before.
  const expected = { manager: ['take_payment', 'upload_receipts', 'invoice', 'separator', 'reports', 'add_menu', 'settings'], viewer: ['reports', 'add_menu'] };
  for (const [state, items] of Object.entries(expected)) {
    const { context, page, errors } = await mountTemplateApp({ app: MONEY, slots: true, width: 'desktop', state });
    try { assert.deepEqual(await slotIds(page, MONEY.slot), items, state); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const overlays = { [MONEY.slot]: { added: [{ id: 'org:statement', kind: 'button', label: 'Statement', icon: 'fa-file-lines', action: { type: 'route', route: { url: 'https://example.com/statement' } } }],
    changes: { invoice: { label: 'Bill customer' }, reports: { hidden: true } } } };
  const { context, page, errors } = await mountTemplateApp({ app: MONEY, slots: true, width: 'desktop', state: 'manager', overlays });
  try {
    assert.deepEqual(await slotIds(page, MONEY.slot), ['take_payment', 'upload_receipts', 'invoice', 'separator', 'add_menu', 'org:statement', 'settings']);
    assert.equal(await page.locator('app-slot [data-money-receipt-input][hidden]').count(), 1);
    assert.equal(await page.locator('[data-money-open-modal="invoice"] span').innerText(), 'Bill customer');
    for (const selector of ['[data-money-take-payment]', '[data-money-open-modal="invoice"]', '[data-money-open-modal="settings"]']) await page.click(selector);
    assert.deepEqual(await page.evaluate(() => window.calls), ['modal:take_payment', 'modal:invoice', 'modal:settings'], 'each click runs once, through the slot');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), 'libraries/apps/money/project.js'), declaredBy('libraries/apps/money/project.js'));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
