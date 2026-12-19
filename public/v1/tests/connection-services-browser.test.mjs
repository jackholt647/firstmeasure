import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { assess, postSchema } from '../social/posts.ts';

const file = (name) => fileURLToPath(new URL('../../' + name, import.meta.url));
test('company connections group live services, tag what each feeds, distinguish samples and respect access', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 920 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://portal.test/**', async (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path === '/')
        return r.fulfill({
          contentType: 'text/html',
          body: '<meta charset="utf-8"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><style>body{margin:0;font:14px Arial;--primary:#b72f24;--on-primary:white;}main{height:100vh}</style><main></main>',
        });
      if (path === '/images/logo_square.png' || path.startsWith('/libraries/service-icons/')) return r.fulfill({ path: file(path.slice(1)) });
      if (path.endsWith('/connections'))
        return r.fulfill({
          json: {
            connections: [
              {
                id: 'custom',
                name: 'Estimator',
                enabledOperations: ['jobs.read'],
                enabled: true,
                description: 'Job records',
              },
            ],
          },
        });
      if (path.endsWith('/google-calendar'))
        return r.fulfill({
          json: { account: { enabled: true, mode: 'google', googleEmail: 'owner@example.com', events: 'mine' } },
        });
      if (path.endsWith('/library'))
        return r.fulfill({
          json: {
            entries: [
              { id: 'x', name: 'X', service: 'x', aliases: ['twitter'], description: 'Social posts', status: 'builtin' },
              { id: 'quickbooks-online', name: 'QuickBooks Online', service: 'quickbooks', aliases: ['qbo'], description: 'Books', status: 'builtin' },
              { id: 'abc-supply', name: 'ABC Supply', aliases: ['supplier'], domain: 'abcsupply.com', status: 'guidance', connector: null },
            ],
          },
        });
      // Google Business Profile is connected to a location; YouTube is not connected yet (integrations/google-social.ts).
      if (path.endsWith('/google-social/google'))
        return r.fulfill({
          json: {
            configured: { oauth: true },
            samplesAllowed: false,
            account: { channel: 'google', mode: 'google', status: 'active', choices: [{ id: 'accounts/1/locations/2', title: 'Blue Roofing Dayton', detail: 'Dayton' }, { id: 'accounts/1/locations/3', title: 'Blue Roofing Cincinnati', detail: '' }], chosen: { id: 'accounts/1/locations/2', title: 'Blue Roofing Dayton', detail: 'Dayton' }, settings: { action: 'BOOK', url: 'https://blue.example/book' }, lastError: '', reconnect: false },
          },
        });
      // Facebook, Instagram, lead forms and Threads: one connection (integrations/meta/).
      if (path.endsWith('/meta'))
        return r.fulfill({
          json: { configured: { meta: true, threads: true }, threads: null,
            account: { id: 'm', revision: 1, status: 'connected', pages: [{ id: '1', name: 'Holt Roofing', instagram: { username: 'holtroofing' } }], pageId: '1', pageName: 'Holt Roofing', instagramUsername: 'holtroofing', leads: true, lastError: '' } },
        });
      if (path.endsWith('/google-social/youtube'))
        return r.fulfill({ json: { configured: { oauth: true }, samplesAllowed: false, account: null } });
      // LinkedIn, X and TikTok (integrations/social/): a chosen Page, an account to sign in again, a private TikTok.
      if (path.endsWith('/social/linkedin'))
        return r.fulfill({
          json: { channel: 'linkedin', name: 'LinkedIn', accountNoun: 'company Page', configured: true, limits: '',
            account: { channel: 'linkedin', status: 'connected', accountId: 'urn:li:organization:11', accountName: 'Elm Roofing', accountUrl: 'https://www.linkedin.com/company/elm-roofing/',
              choices: [{ id: 'urn:li:organization:11', name: 'Elm Roofing' }, { id: 'urn:li:organization:22', name: 'Elm Gutters' }], lastError: '', lastPostAt: '', reconnect: false } },
        });
      if (path.endsWith('/social/x'))
        return r.fulfill({
          json: { channel: 'x', name: 'X', accountNoun: 'account', configured: true, limits: '',
            account: { channel: 'x', status: 'connected', accountId: '42', accountName: '@elmroofing', choices: [{ id: '42', name: '@elmroofing' }], lastError: 'X needs you to sign in again.', reconnect: true } },
        });
      if (path.endsWith('/social/tiktok'))
        return r.fulfill({
          json: { channel: 'tiktok', name: 'TikTok', accountNoun: 'account', configured: true, limits: 'Until TikTok approves FirstMate\'s app, posts FirstMate makes are visible only to the account owner.',
            account: { channel: 'tiktok', status: 'connected', accountId: 'oid1', accountName: 'Elm Roofing @elmroofing', choices: [], lastError: '', reconnect: false } },
        });
      if (path.endsWith('/google-ads'))
        return r.fulfill({
          json: { configured: { oauth: true, forms: true }, samplesAllowed: false,
            connection: { id: 'google_ads', mode: 'google', status: 'active', signedIn: true, lsaEnabled: false, accounts: [], counts: {}, forms: { enabled: false } } },
        });
      if (path.endsWith('/quickbooks'))
        return r.fulfill({ json: { account: { enabled: true, mode: 'sample', companyName: 'Demo Books' } } });
      return r.fulfill({ status: 404 });
    });
    await page.goto('https://portal.test/');
    await page.addStyleTag({ path: file('portal/theme.css') });
    await page.addScriptTag({ path: file('libraries/apps/settings/connections.js') });
    await page.evaluate(
      async (checks) => {
        window.opens = [];
        window.FirstMateAgenticFlow = { open: (_, o) => opens.push(o) };
        window.PlatformAPI = {
          appFlags: { has: () => true },
          publication: {
            invoke: async (org, action, target) => {
              if (org !== 'roof' || action !== 'social-post.inspect' || target.organizationId !== 'roof') throw Error();
              return { value: { delivery: 'manual', checks, connections: [{ channel: 'google', connected: true, account: 'Blue Roofing Dayton', reconnect: false }, { channel: 'youtube', connected: false, account: '', reconnect: false }, { channel: 'linkedin', connected: true, account: 'Elm Roofing', reconnect: false }, { channel: 'x', connected: false, account: '@elmroofing', reconnect: true }, { channel: 'tiktok', connected: true, account: 'Elm Roofing @elmroofing', reconnect: false }, { channel: 'facebook', connected: true, account: 'Holt Roofing', reconnect: false }, { channel: 'instagram', connected: false, account: '', reconnect: true }, { channel: 'threads', connected: false, account: '', reconnect: false }] } };
            },
            read: async () => ({
              result: {
                status: 'ready',
                value: {
                  sources: [
                    { id: 'facebook_lead_ads', ready: true, items: [{ name: 'Roof leads', status: 'active' }] },
                  ],
                },
              },
            }),
          },
        };
        window.handle = await FirstMateConnections.mount(document.querySelector('main'), { orgId: 'roof' });
      },
      assess(postSchema.parse({}), []),
    );
    const group = (name) => page.locator('[data-provider="' + name + '"]');
    await group('Google').getByText('owner@example.com').waitFor();
    await group('Accounting').getByText('Sample').waitFor();
    // Google Business Profile, YouTube, LinkedIn, X, TikTok, Facebook, Instagram and Threads are real connections
    // (social/publishers.ts); none is shared by hand.
    assert.equal(await page.getByText('Manual', { exact: true }).count(), 0);
    assert.match(await page.locator('[data-social-connection=linkedin]').innerText(), /Elm Roofing[\s\S]*Connected/);
    assert.match(await page.locator('[data-social-connection=x]').innerText(), /Sign in again/);
    assert.match(await page.locator('[data-social-connection=tiktok]').innerText(), /Connected/);
    // Facebook, Instagram, Facebook Lead Ads and Threads are one connection, so one row with one state.
    assert.match(await page.locator('[data-service=meta]').innerText(), /Facebook & Instagram[\s\S]*Holt Roofing · @holtroofing[\s\S]*Connected/);
    for (const channel of ['facebook', 'instagram', 'threads']) assert.equal(await page.locator(`[data-social-connection=${channel}]`).count(), 0);
    assert.match(await page.locator('[data-social-connection=google]').innerText(), /Blue Roofing Dayton[\s\S]*Connected/);
    assert.match(await page.locator('[data-social-connection=youtube]').innerText(), /Not connected/);
    // GP-668: every row says which parts of FirstMate it feeds; social networks are only for posts.
    assert.equal(await page.locator('.ic-tag', { hasText: /^Social posts$/ }).count(), 6);
    assert.match(await page.locator('[data-quickbooks] .ic-tags').innerText(), /Invoices[\s\S]*Payments/);
    assert.match(await page.locator('[data-google-calendar] .ic-tags').innerText(), /Schedule/);
    assert.match(await group('Google').innerText(), /Finish setup/);
    // Google Ads is one row, its state read from the connection itself.
    assert.match(await page.locator('[data-google-ads]').innerText(), /Google Ads[\s\S]*Finish setup/);
    assert.equal(await page.locator('[data-service=google_lsa]').count(), 0);
    assert.equal(await page.locator('[data-provider] [data-tone=active]').count(), 5, 'Calendar, Business Profile, LinkedIn, TikTok, and Facebook & Instagram');
    // GP-668: no title, no social post planner; search and Custom share one header row.
    assert.equal(await page.locator('.ic-main h2').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Schedule a post' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Share now' }).count(), 0);
    assert.equal(await page.locator('.ic-bar').getByRole('button', { name: 'Custom', exact: true }).count(), 1);
    assert.equal(await page.locator('.ic-bar').getByRole('searchbox').count(), 1);
    await page.evaluate(() => Promise.all([document.fonts.ready, ...Array.from(document.images, (img) => img.decode())]));
    // GP-667: every connection shows its own brand mark (a loaded image), never a generic glyph.
    assert.deepEqual(
      // Connections made with the assistant (data-service=custom) show their own uploaded logo or initial.
      await page.$$eval('[data-service]:not([data-service=custom]) .ic-mark', (marks) =>
        marks
          .filter((m) => !m.querySelector('img')?.naturalWidth)
          .map((m) => m.closest('[data-service]').dataset.service),
      ),
      [],
    );
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/services.png' });
    // The Business Profile row opens its panel: the location, the default button and Disconnect.
    await page.locator('[data-social-connection=google]').click();
    await page.locator('[data-cx-status]').getByText('Connected').waitFor();
    assert.match(await page.locator('.cx-card').first().innerText(), /Account[\s\S]*Blue Roofing Dayton[\s\S]*Dayton[\s\S]*Change[\s\S]*Last post/);
    assert.equal(await page.locator('[data-gs-form] select[name=action]').inputValue(), 'BOOK');
    assert.equal(await page.locator('[data-gs-form] input[name=url]').inputValue(), 'https://blue.example/book');
    assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 1);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/google-business.png' });
    await page.locator('[data-back]').click();
    await page.locator('[data-social-connection=youtube]').click();
    await page.getByRole('button', { name: 'Connect YouTube' }).waitFor();
    await page.locator('[data-back]').click();
    // LinkedIn: the chosen Page, a choice of the Pages the person administers, and Disconnect.
    await page.locator('[data-social-connection=linkedin]').click();
    await page.locator('[data-cx-status]').getByText('Connected').waitFor();
    assert.match(await page.locator('.cx-card').first().innerText(), /Account[\s\S]*Elm Roofing[\s\S]*Change[\s\S]*Nothing posted yet/);
    assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 1);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/linkedin.png' });
    await page.locator('[data-back]').click();
    // X lost its sign-in: the panel says so and offers to sign in again.
    await page.locator('[data-social-connection=x]').click();
    await page.getByRole('button', { name: 'Sign in again' }).waitFor();
    assert.match(await page.locator('[data-cx-alert]').innerText(), /sign in again/);
    await page.locator('[data-back]').click();
    // TikTok says its posts are private until the app is approved.
    await page.locator('[data-social-connection=tiktok]').click();
    await page.locator('[data-cx-status]').getByText('Connected').waitFor();
    assert.match(await page.locator('[data-cx-alert]').innerText(), /visible only to the account owner/);
    await page.locator('[data-back]').click();
    await group('Google').getByText('owner@example.com').waitFor();
    const search = page.getByRole('searchbox');
    for (const name of ['instagram', 'threads', 'facebook lead']) {
      await search.fill(name);
      assert.deepEqual(await page.locator('[data-service]:visible').evaluateAll((rows) => rows.map((r) => r.dataset.service)), ['meta'], name);
    }
    await search.fill('social posts');
    assert.equal(await page.locator('[data-service]:visible').count(), 6);
    await search.fill('estimator');
    assert.equal(await page.locator('[data-id=custom]:visible').count(), 1);
    // Custom connections: the search finds what can be added from the server's library. A built-in service is its own
    // row (an alias finds it), a common custom one opens the agentic workflow, and Custom… is always last.
    await search.fill('twitter');
    assert.deepEqual(await page.locator('[data-service]:visible').evaluateAll((rows) => rows.map((r) => r.dataset.channel)), ['x']);
    assert.deepEqual(await page.locator('[data-add] strong').allInnerTexts(), ['Custom…']);
    await search.fill('qbo');
    assert.equal(await page.locator('[data-quickbooks]:visible').count(), 1);
    await search.fill('supplier');
    assert.deepEqual(await page.locator('[data-add] strong').allInnerTexts(), ['ABC Supply', 'Custom…']);
    assert.equal(await page.getByText('Add a connection').count(), 1);
    await search.fill('');
    assert.equal(await page.locator('[data-add]').count(), 0);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => (document.documentElement.dataset.fmTheme = 'dark'));
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/services-phone.png' });
    assert.ok(
      await page.evaluate(() => {
        const m = document.querySelector('.ic-main');
        return m.scrollWidth <= m.clientWidth;
      }),
    );
    const bar = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { search: r('.ic-bar .ic-search'), button: r('.ic-bar [data-new]') };
    });
    assert.ok(Math.abs(bar.search.top + bar.search.height / 2 - (bar.button.top + bar.button.height / 2)) < 2, 'search and Custom on one row');
    assert.ok(bar.search.right <= bar.button.left, 'search left of Custom');
    await page.evaluate(async () => {
      PlatformAPI.publication.invoke = async () => {
        throw Error('denied');
      };
      await handle.refresh();
    });
    await group('Google').getByText('owner@example.com').waitFor();
    assert.equal(await page.locator('[data-service=social]').count(), 0);
    await page.evaluate(async () => {
      PlatformAPI.appFlags.has = () => false;
      await handle.refresh();
    });
    assert.equal(await page.locator('[data-provider]').count(), 0);
    assert.equal(await page.locator('[data-id=custom]:visible').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
