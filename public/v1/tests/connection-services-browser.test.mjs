import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { assess, postSchema } from '../social/posts.ts';

const file = (name) => fileURLToPath(new URL('../../' + name, import.meta.url));
test('company connections group live services, distinguish samples, respect access and launch both social flows', async () => {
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
      if (path.startsWith('/libraries/service-icons/')) return r.fulfill({ path: file(path.slice(1)) });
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
              return { value: { delivery: 'manual', checks } };
            },
            read: async () => ({
              result: {
                status: 'ready',
                value: {
                  sources: [
                    { id: 'google_lsa', ready: true, items: [{ name: 'Local ads', status: 'paused' }] },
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
    await group('Google').getByText('Syncing').waitFor();
    await group('Accounting').getByText('Sample on').waitFor();
    assert.equal(await page.getByText('Manual only', { exact: true }).count(), 8);
    assert.match(await group('Meta').innerText(), /Importing/);
    assert.match(await group('Google').innerText(), /Paused/);
    assert.equal(await page.locator('[data-tone=active]').count(), 2);
    await page.getByRole('button', { name: 'Schedule a post' }).click();
    await page.getByRole('button', { name: 'Share now' }).click();
    assert.deepEqual(await page.evaluate(() => opens), [
      { orgId: 'roof', flowId: 'social_post' },
      { orgId: 'roof', flowId: 'social_post_now' },
    ]);
    await page.evaluate(() => Promise.all([document.fonts.ready, ...Array.from(document.images, (img) => img.decode())]));
    // GP-667: every connection shows its own brand mark (a loaded image), never a generic glyph.
    assert.deepEqual(
      await page.$$eval('[data-service] .ic-mark', (marks) =>
        marks
          .filter((m) => !m.querySelector('img')?.naturalWidth)
          .map((m) => m.closest('[data-service]').dataset.service),
      ),
      [],
    );
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/services.png' });
    const search = page.getByRole('searchbox');
    await search.fill('instagram');
    assert.equal(await page.locator('[data-service]:visible').count(), 1);
    await search.fill('jobs read');
    await page.getByText('On · jobs read').waitFor();
    await search.fill('estimator');
    assert.equal(await page.locator('[data-id=custom]:visible').count(), 1);
    await search.fill('');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => (document.documentElement.dataset.fmTheme = 'dark'));
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/services-phone.png' });
    assert.ok(
      await page.evaluate(() => {
        const m = document.querySelector('.ic-main');
        return m.scrollWidth <= m.clientWidth;
      }),
    );
    await page.evaluate(async () => {
      PlatformAPI.publication.invoke = async () => {
        throw Error('denied');
      };
      await handle.refresh();
    });
    await page.getByText(/unavailable for this account/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Share now' }).count(), 0);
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
