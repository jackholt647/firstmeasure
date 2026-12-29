import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const lib = (path) => readFile(new URL(`../../libraries/${path}`, import.meta.url), 'utf8');

/** The band on a page of its own, over a company whose records are kept in the page (window.branch, window.style). */
async function open(run, { empty = false } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1050, height: 800 } });
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    await page.route('http://brand.test/**', (route) => route.request().url() === 'http://brand.test/' ? route.fulfill({ contentType: 'text/html', body: '<html><body><main id="brand"></main></body></html>' })
      : route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#992244"/></svg>' }));
    await page.goto('http://brand.test/');
    await page.addStyleTag({ content: await lib('brand-kit/brand-kit.css') });
    await page.evaluate((empty) => {
      const branding = { logo: 'legacy.png', logo_node_url: 'http://brand.test/primary.svg', colors: { primary: '#992244', secondary: '#123456' }, typography: { document_font_family: 'Lato' }, logo_display: { shape: 'circle' } };
      window.branch = empty ? null : { branding, unrelated: 'preserved' }; window.style = empty ? null : { branding: {} }; window.themes = []; window.down = false;
      const copy = (value) => value && structuredClone(value);
      window.__applyTheme = (theme) => window.themes.push(theme);
      window.PlatformRealtime = { subscribe: (_org, topic, fn) => { window.topic = topic; window.tell = fn; return () => {}; } };
      window.PlatformAPI = {
        orgs: { portalState: async () => empty ? { global: null, organization: null } : { global: { data: { branding: {} } }, organization: { data: { branding: {} } } }, patchGlobal: async () => ({ ok: true }) },
        branches: { get: async () => window.branch && { data: copy(window.branch) }, save: async (_org, _branch, data) => { if (window.down) throw new TypeError('Failed to fetch'); window.branch = copy(data); } },
        branchModules: { get: async () => window.style && { data: copy(window.style) }, save: async (_org, _branch, _module, data) => { window.style = copy(data); } },
        brandingMedia: { list: async () => ({ media: [{ id: 'alt', slot: 'alternate_logo', src: 'http://brand.test/alt.svg' }] }), imageRef: (_org, item) => ({ src: item.src, thumb: item.src, media_id: item.id, label: 'Alternate' }) }
      };
    }, empty);
    for (const file of ['editor-frame/editor-frame.js', 'brand-kit/brand-kit.js', 'color-picker/firstmate-color-picker.js']) await page.addScriptTag({ content: await lib(file) });
    await page.evaluate(async () => { window.band = PlatformBrandKit.mount(document.querySelector('#brand'), { orgId: 'org', branchId: 'default', prefix: 'ds' }); await window.band.model.ready; });
    await page.waitForSelector('#dsPrimary');
    await run(page);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

test('the brand band: logo, colors and fonts changed in place, saved by themselves', async () => open(async (page) => {
  assert.equal(await page.locator('#dsLogoPreviewImg').getAttribute('src'), 'http://brand.test/primary.svg');
  assert.equal(await page.getByRole('button', { name: /generate|save/i }).count(), 0, 'no generate button, no Save');
  assert.ok((await page.locator('.fmbk-card').boundingBox()).height < 100, 'one small band');

  await page.locator('#dsPrimaryHex').fill('224466');
  await page.locator('#dsPrimaryHex').dispatchEvent('change');
  await page.locator('#dsBrandFont').selectOption('Inter');
  await page.locator('#dsTitleFont').selectOption('Poppins');
  await page.waitForFunction(() => window.branch.branding.typography?.display_font_family === 'Poppins' && window.style.branding.colors?.primary === '#224466');
  assert.deepEqual(await page.evaluate(() => [window.branch.branding.colors.primary, window.branch.branding.typography.body_font_family, window.branch.unrelated]), ['#224466', 'Inter', 'preserved']);
  await page.waitForFunction(() => window.themes.at(-1)?.primary === '#224466', null, { timeout: 3000 });
  await page.locator('#dsTitleFont').selectOption('');
  await page.waitForFunction(() => window.branch.branding.typography.display_font_family === '');

  // The logo opens what belongs to it, and closes again.
  const logo = page.locator('[data-brand-logo]');
  assert.equal(await page.locator('.fmbk-drawer').evaluate((el) => el.inert), true);
  await logo.click();
  assert.equal(await logo.getAttribute('aria-expanded'), 'true');
  for (const [choice, shape, rounded] of [['square', 'square', false], ['rounded_square', 'square', true], ['circle', 'circle', false]]) {
    await page.locator(`input[name="dsLogoShape"][value="${choice}"]`).check();
    await page.waitForFunction(({ shape, rounded }) => window.branch.branding.logo_display?.shape === shape && window.branch.branding.logo_display?.rounded_corners === rounded, { shape, rounded });
  }
  await page.locator('[data-brand-primary]').click();
  await page.waitForFunction(() => window.branch.branding.logo === 'http://brand.test/alt.svg');
  assert.equal(await page.locator('#dsLogoPreviewImg').getAttribute('src'), 'http://brand.test/alt.svg');
  await logo.click();
  assert.equal(await logo.getAttribute('aria-expanded'), 'false');

  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}));

test('a brand save that did not get through is tried again, and a change made elsewhere shows by itself', async () => open(async (page) => {
  await page.evaluate(() => { window.down = true; });
  await page.locator('#dsSecondaryHex').fill('334455');
  await page.locator('#dsSecondaryHex').dispatchEvent('change');
  await page.waitForFunction(() => window.band.model.status === 'retrying');
  await page.evaluate(() => { window.down = false; });
  await page.waitForFunction(() => window.branch.branding.colors.secondary === '#334455', null, { timeout: 15000 });
  // The assistant's brand_change says so on this topic (documents/brand-assistant.ts).
  assert.equal(await page.evaluate(() => window.topic), 'branding');
  await page.waitForFunction(() => window.band.model.status === 'saved');
  await page.evaluate(() => { window.style.branding.colors = window.branch.branding.colors = { ...window.branch.branding.colors, primary: '#0F766E' }; window.tell(); });
  await page.waitForFunction(() => document.querySelector('#dsPrimaryHex').value.toUpperCase() === '0F766E');
}));

test('the brand band opens on a company with nothing set yet', async () => open(async (page) => {
  assert.deepEqual(await page.evaluate(() => { const { font, primary, palette } = window.band.model.value; return [font, primary, palette.length]; }), ['Montserrat', '#D93025', 6]);
}, { empty: true }));
