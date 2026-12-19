// The three screens every connection shares (connectionPanel in apps/settings/connections.js): setup (not connected, or a
// sign-in that was started and closed), choose (which Page, location or account) and connected (the header, then cards).
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
const file = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

// Facebook, Instagram, Facebook Lead Ads and Threads are one connection: each way in opens the same screen.
const META = 'Facebook & Instagram';
const NAMES = {
  google_calendar: 'Google Calendar', google_ads: 'Google Ads', quickbooks: 'QuickBooks Online', meta: META, facebook_lead_ads: META,
  social_facebook: META, social_instagram: META, social_threads: META, social_google: 'Google Business Profile',
  social_youtube: 'YouTube', social_linkedin: 'LinkedIn', social_x: 'X', social_tiktok: 'TikTok',
};
const PAGES = [{ id: '1', name: 'FirstMate', instagram: { username: '1stmateai' } }, { id: '2', name: 'Castle Construction', instagram: null }, { id: '3', name: 'Castle Moving Co', instagram: null }];
const meta = (account, threads = null) => ({ configured: { meta: true, threads: true }, account: { id: 'm', revision: 1, status: 'connected', pages: PAGES, pageId: '1', pageName: 'FirstMate', instagramUsername: '1stmateai', leads: true, lastError: '', ...account }, threads });
const social = (channel, name, noun, account, limits = '') => ({ channel, name, accountNoun: noun, configured: true, limits, account: { channel, status: 'connected', accountId: '1', accountName: '@elmroofing', accountUrl: 'https://example.test/elm', choices: [{ id: '1', name: 'Elm Roofing' }, { id: '2', name: 'Elm Gutters' }], lastError: '', lastPostAt: '2026-12-18T15:00:00Z', lastPostUrl: 'https://example.test/post', reconnect: false, ...account } });
const google = (channel, account) => ({ configured: { oauth: true }, samplesAllowed: false, account: { channel, mode: 'google', status: 'active', choices: [{ id: 'a', title: 'Elm Roofing Dayton', detail: '12 Main St, Dayton' }, { id: 'b', title: 'Elm Roofing Xenia', detail: '4 Oak St, Xenia' }], chosen: { id: 'a', title: 'Elm Roofing Dayton', detail: '12 Main St, Dayton' }, settings: { action: 'BOOK', url: 'https://elm.test/book' }, lastError: '', reconnect: false, lastPostAt: '', ...account } });
const ads = (connection) => ({ configured: { oauth: true, forms: true }, samplesAllowed: false, connection: { id: 'google_ads', revision: 1, mode: 'google', status: 'active', signedIn: true, lsaEnabled: true, accessible: [{ id: '1112223333', name: 'Elm Roofing' }, { id: '4445556666', name: 'Elm Gutters' }], accounts: [{ customerId: '1112223333', name: 'Elm Roofing' }], counts: { leads: 12, recordings: 9, formLeads: 3 }, lastPollAt: new Date().toISOString(), feedback: { enabled: true }, forms: { enabled: true, url: 'https://dev.1m8.ai/v1/public/integrations/google-ads/forms/ghk_0123456789abcdef', key: 'k3yk3yk3yk3yk3yk3y' }, ...connection } });
const books = { accounts: [{ id: '1', name: 'Checking', type: 'Bank' }, { id: '2', name: 'Undeposited Funds', type: 'Other Current Asset' }, { id: '3', name: 'Job Materials', type: 'Cost of Goods Sold' }], items: [{ id: '1', name: 'Services' }] };
const settings = { startDate: '2026-12-01', projects: 'sub_customer', tax: 'line', paymentsFromQuickBooks: 'record', items: { sales: '1', estimates: '1' }, accounts: { deposit: '2', bank: '1', fees: '3', refunds: '1', purchaseOrders: '3', bills: '3', expenses: '3', expensesPaidFrom: '1' }, branches: 'none', locations: {}, estimates: { when: 'accepted', documentTypes: ['proposal'] }, send: { customers: true, invoices: true, payments: true } };
const qb = (account) => ({ records: [], configured: { oauth: true }, samplesAllowed: false, branches: [], documentTypes: [{ id: 'proposal', label: 'Proposals' }, { id: 'change_order', label: 'Change orders' }], account: { mode: 'quickbooks', status: 'active', enabled: true, companyName: 'Elm Roofing LLC', counts: { customer: { synced: 41 }, invoice: { synced: 18, failed: 1 } }, lastSyncAt: new Date().toISOString(), lastError: '', problems: [], waitingOn: [], reference: books, settings, ...account } });
const calendar = (account) => ({ configured: { oauth: true }, samplesAllowed: false, canSyncAll: true, canEdit: true, groups: [{ id: 'install', label: 'Install', name: 'Install', color: '#16a34a' }, { id: 'inspection', label: 'Inspection', name: 'Inspection', color: '#2563eb' }], layout: { calendars: [{ id: 'c1', name: 'Production', color: '#16a34a' }], assign: { install: 'c1', inspection: 'c1' } }, account: { mode: 'google', status: 'active', enabled: true, googleEmail: 'pat@elm.test', events: 'mine', counts: { linked: 42, in: 3 }, lastSyncAt: new Date().toISOString(), lastError: '', notices: [], ...account } });

/** Connections that are signed in: what their route answers, the state their header shows, and something on the screen. */
const CONNECTED = [
  ['meta', 'connected', meta({}), 'Connected', /FirstMate[\s\S]*Your company Page[\s\S]*Facebook posts[\s\S]*Instagram posts[\s\S]*@1stmateai[\s\S]*Lead forms[\s\S]*Threads posts[\s\S]*Connect/],
  ['meta', 'no-instagram', meta({ pageId: '2', pageName: 'Castle Construction', instagramUsername: '', leads: false }, { status: 'connected', username: 'castle' }), 'Connected', /No Instagram professional account is linked[\s\S]*Check again[\s\S]*@castle/],
  ['meta', 'threads-only', { ...meta({}, { status: 'connected', username: 'castle' }), account: null }, 'Connected', /Facebook Page[\s\S]*Not connected[\s\S]*Connect[\s\S]*@castle/],
  ['meta', 'reconnect', meta({ status: 'reconnect', lastError: "Meta no longer accepts FirstMate's sign-in. Reconnect." }), 'Sign in again', /Meta no longer accepts/],
  ['social_linkedin', 'connected', social('linkedin', 'LinkedIn', 'company Page'), 'Connected', /Account[\s\S]*Change[\s\S]*Last post[\s\S]*Open/],
  ['social_x', 'problem', social('x', 'X', 'account', { lastError: 'X refused the post.', choices: [], lastPostAt: '' }), 'Needs attention', /X refused the post[\s\S]*Nothing posted yet/],
  ['social_tiktok', 'connected', social('tiktok', 'TikTok', 'account', { choices: [] }, "Until TikTok approves FirstMate's app, posts are visible only to you."), 'Connected', /visible only to you/],
  ['social_google', 'connected', google('google', {}), 'Connected', /Elm Roofing Dayton[\s\S]*Last post[\s\S]*New posts/],
  ['social_youtube', 'connected', google('youtube', { settings: { privacy: 'unlisted' }, signedInAs: 'pat@elm.test' }), 'Connected', /signed in as pat@elm\.test[\s\S]*Who can watch/],
  ['google_ads', 'connected', ads({}), 'Connected', /Elm Roofing[\s\S]*12 leads[\s\S]*Local Services leads[\s\S]*Webhook URL[\s\S]*Key/],
  ['google_ads', 'forms-only', ads({ mode: 'forms', signedIn: false, lsaEnabled: false, accounts: [], accessible: [] }), 'Connected', /Google account[\s\S]*Sign in[\s\S]*Lead forms/],
  ['quickbooks', 'connected', qb({}), 'Connected', /Elm Roofing LLC[\s\S]*What's sent[\s\S]*Change/],
  ['quickbooks', 'setup', qb({ status: 'setup', enabled: false }), 'Finish setup', /What to send[\s\S]*Invoice lines[\s\S]*Job costs/],
  ['google_calendar', 'connected', calendar({}), 'Connected', /pat@elm.test[\s\S]*42 events in Google[\s\S]*Send[\s\S]*Go back[\s\S]*Calendars/],
  ['google_calendar', 'nothing', calendar({ counts: { linked: 0, elsewhere: 68 } }), 'Connected', /Nothing is going to Google[\s\S]*68 events[\s\S]*Send every event[\s\S]*Account/],
  ['google_calendar', 'paused', calendar({ enabled: false }), 'Paused', /pat@elm.test/],
];
/** Signed in with nothing chosen yet: the question, the first choice and what picking it saves. */
const CHOOSE = [
  ['meta', meta({ status: 'choose_page', pageId: '', pageName: '', instagramUsername: '', signedInAs: 'Pat Elm' }), 'Choose your company Page', { pageId: '1', expectedRevision: 1 }],
  ['social_linkedin', social('linkedin', 'LinkedIn', 'company Page', { status: 'choose', accountId: '' }), 'Choose your company Page', { accountId: '1' }],
  ['social_google', google('google', { status: 'choose', chosen: null, signedInAs: 'office@elm.test' }), 'Choose your location', { choice: 'a' }],
  ['google_ads', ads({ status: 'choose_accounts', accounts: [], lsaEnabled: false, forms: {}, signedInAs: 'ads@elm.test' }), 'Choose your Ads accounts', { accounts: [{ customerId: '1112223333' }], lsaEnabled: true, expectedRevision: 1 }],
];

/** What each connection's own route answers: never connected, or a sign-in that was started and closed. */
function state(path, kind) {
  const open = kind === 'abandoned', on = kind !== 'unavailable', account = open ? { id: 'a', status: 'authorizing', mode: 'google', revision: 1, pages: [], choices: [], counts: {}, settings: {} } : null;
  if (path.endsWith('/meta')) return { configured: { meta: on, threads: on }, account, threads: open ? { status: 'authorizing' } : null };
  if (path.endsWith('/google-ads')) return { configured: { oauth: on, forms: true }, samplesAllowed: false, connection: open ? { id: 'google_ads', mode: 'google', status: 'authorizing', signedIn: false, accessible: [], accounts: [], counts: {}, forms: { enabled: false, url: '' } } : null };
  if (/\/social\/\w+$/.test(path)) return { configured: on, limits: '', accountNoun: 'account', account };
  return { configured: { oauth: on }, samplesAllowed: false, account };
}

async function open(browser, width, answer, writes = []) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.route('**/*', (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><body style="margin:24px;font-family:sans-serif;--primary:#004aad"><main class="ic-root" style="display:block"></main>' });
    if (path.startsWith('/libraries/service-icons/')) return r.fulfill({ path: file(path.slice(1)), contentType: path.endsWith('.svg') ? 'image/svg+xml' : 'image/png' });
    if (path.startsWith('/v1/integrations/')) {
      if (r.request().method() !== 'GET') { writes.push(r.request().postDataJSON()); return r.fulfill({ json: answer(path) }); }
      return r.fulfill({ json: answer(path) });
    }
    if (path.startsWith('/ajax/')) return r.continue();
    return r.fulfill({ status: 404, json: {} });
  });
  await page.goto('https://portal.test/');
  if (fs.existsSync(file('portal/theme.css'))) await page.addStyleTag({ path: file('portal/theme.css') });
  await page.addScriptTag({ path: file('libraries/apps/settings/connections.js') });
  await page.evaluate(() => {
    window.PlatformAPI = { appFlags: { has: () => true }, publication: { read: async () => ({ result: { status: 'ready', value: { sources: [
      { id: 'facebook_lead_ads', title: 'Facebook Lead Ads', description: '', setup: 'meta_lead_ads', ready: true, requires: [], items: [], status: 'available' }] } } }) } };
  });
  page.show = (connection) => page.evaluate(async (id) => {
    window.handle?.destroy?.();
    const main = document.querySelector('main'), host = document.createElement('div');
    main.replaceChildren(host);
    window.handle = await FirstMateConnections.mountConnection(host, { orgId: 'roof', connection: id });
  }, connection);
  page.fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  return page;
}
/** Everything to press looks like a button: a visible border or a filled background. */
const bordered = async (page, at) => assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.cx-setup .ls-btn, .cx-body .ls-btn')].filter((b) => { const s = getComputedStyle(b); return s.borderTopWidth === '0px' || /, 0\)$|^transparent$/.test(s.borderTopColor); }).map((b) => b.textContent)), [], `${at}: buttons have borders`);
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : null;

test('every connection that is not connected shows the same setup screen', async () => {
  const browser = await launch();
  try {
    let kind = 'new';
    for (const width of [1100, 375]) {
      const page = await open(browser, width, (path) => state(path, kind));
      for (kind of ['new', 'abandoned', 'unavailable']) {
        const places = new Set();
        for (const [id, name] of Object.entries(NAMES)) {
          await page.show(id);
          const button = page.getByRole('button', { name: `Connect ${name}`, exact: true });
          await button.waitFor();
          const at = `${id} ${kind} ${width}`;
          assert.equal(await button.isEnabled(), kind !== 'unavailable', at);
          assert.equal(await page.locator('.cx-setup dt').count(), 3, at);
          assert.equal(await page.locator('.cx-head:visible').count(), 0, `${at}: one header`);
          assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 0, at);
          assert.equal(await page.fits(), true, `${at}: fits`);
          const box = await button.boundingBox();
          places.add([box.x, box.y, box.width, box.height].map(Math.round).join(','));
          await bordered(page, at);
          if (kind === 'new') await shot(page, `setup-${id}-${width}`);
        }
        assert.equal(places.size, 1, `the button is in one place (${kind}, ${width}): ${[...places].join(' / ')}`);
      }
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('signed in with nothing chosen, every connection asks the same way and saves the choice', async () => {
  const browser = await launch();
  try {
    for (const width of [1100, 375]) {
      let answer = null;
      const writes = [], page = await open(browser, width, () => answer, writes);
      for (const [id, body, title, saved] of CHOOSE) {
        answer = body; writes.length = 0;
        await page.show(id);
        await page.getByRole('heading', { name: title }).waitFor();
        const submit = page.locator('[data-cx-choose] [type=submit]');
        assert.equal(await submit.isDisabled(), true, `${id}: nothing is chosen for you`);
        assert.match(await page.locator('.cx-who').innerText(), id === 'social_linkedin' ? /LinkedIn account[\s\S]*Signed in to LinkedIn/ : /(Pat Elm|@elm\.test)[\s\S]*Signed in to/, `${id}: says which account`);
        await bordered(page, id);
        assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 1, id);
        await page.locator('.cx-option').first().click();
        assert.equal(await page.fits(), true, `${id} ${width}: fits`);
        await shot(page, `choose-${id}-${width}`);
        await submit.click();
        await page.waitForFunction(() => !document.querySelector('[data-cx-choose] [type=submit] .ls-spin'));
        assert.deepEqual(writes[0], saved, id);
      }
      // Signed in to an account with nothing on it: say so, say which account, and offer the way out as the main button.
      for (const [name, body, title, main] of [
        ['empty', google('youtube', { status: 'choose', chosen: null, choices: [], signedInAs: 'pat@elm.test' }), 'No channel found', 'Use another Google account'],
        ['unread', google('youtube', { status: 'choose', chosen: null, choices: [], lastError: 'Google could not be reached.' }), "Couldn't read your channels", 'Try again']]) {
        answer = body;
        await page.show('social_youtube');
        await page.getByRole('heading', { name: title }).waitFor();
        assert.equal(await page.locator('.cx-setup-go .primary').innerText(), main);
        assert.match(await page.locator('.cx-who').innerText(), name === 'empty' ? /pat@elm\.test/ : /Google account/);
        await bordered(page, name);
        await shot(page, `choose-youtube-${name}-${width}`);
      }
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('every connected connection has the same parts: one state, Disconnect in the header, an Account card first', async () => {
  const browser = await launch();
  try {
    for (const width of [1100, 375]) {
      let answer = null;
      const page = await open(browser, width, () => answer);
      for (const [id, name, body, label, says] of CONNECTED) {
        const at = `${id} ${name} ${width}`;
        answer = body;
        await page.show(id);
        await page.locator('.cx-card').first().waitFor({ timeout: 5000 }).catch((e) => { throw new Error(`${at}: ${e.message} ${page.errors}`); });
        assert.equal(await page.locator('[data-cx-status]').innerText(), label, at);
        assert.equal(await page.locator('.cx-card h3').first().innerText(), 'Account', at);
        assert.equal(await page.locator('[data-cx-actions] button').last().innerText(), 'Disconnect', at);
        assert.match(await page.locator('[data-connection-panel]').innerText(), says, at);
        await bordered(page, at);
        assert.equal(await page.fits(), true, `${at}: fits`);
        await shot(page, `on-${id}-${name}-${width}`);
      }
      // Changing the Page opens the same choice, with Cancel back.
      answer = meta({});
      await page.show('meta');
      await page.getByRole('button', { name: 'Change' }).click();
      await page.getByRole('heading', { name: 'Choose your company Page' }).waitFor();
      assert.equal(await page.locator('.cx-option input:checked').getAttribute('value'), '1');
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.getByText('Facebook posts').waitFor();
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
