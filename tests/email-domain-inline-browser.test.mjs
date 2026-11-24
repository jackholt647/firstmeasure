// GP-207: in the Communications setup, a company's own domain (or one bought) for email is set up as more pages of the
// setup's tray, like carrier registration (GP-138): no head, step rail, subtitle or step count, the tray names each
// page, short tooltips instead of explanations, and Back on its first page returns to the three email choices. Saving
// the address closes it ('done'). Settings › Domains still opens the full-screen workflow. An address on the email
// choices and the done page wraps before its @, and only where it must.
// Runs the real domains.js, setup-wizard.js, texting-setup.js and comms-setup.js in Chromium; the API answers are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILES = {
  'domains.js': '../public/libraries/apps/settings/domains.js',
  'setup-wizard.js': '../public/libraries/setup-wizard/setup-wizard.js',
  'texting-setup.js': '../public/libraries/guided-experiences/texting-setup.js',
  'comms-setup.js': '../public/libraries/guided-experiences/comms-setup.js',
};
const file = (name) => readFileSync(new URL(FILES[name], import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const ADDRESS = 'willowmarlintestco379222@firstmatemail.com';
const STUBS = `
  window.__APP = { userOrgId: 'org_1', userId: 'user_1' };
  window.__calls = [];
  window.__domains = [];
  window.__dnsHost = { id: 'godaddy', name: 'GoDaddy', url: 'https://dcc.godaddy.com/control/portfolio/acmeroofing.com/settings?tab=dns', nameservers: ['ns1.domaincontrol.com'] };
  window.__stubDomains = {
    config: async () => ({ configured: true, encryption_configured: true, billing_enabled: false }),
    list: async () => ({ domains: window.__domains }),
    connect: async (orgId, domain) => { window.__calls.push(['connect', domain]); return { registration: { domain, acquisition_type: 'existing', status: 'dns_verification_pending', verification: { host: '_firstmate-verification.' + domain, value: 'token123' }, dns_host: window.__dnsHost } }; },
    attachResources: async (orgId, domain, body) => { window.__calls.push(['attach', domain, body.default_email_local_part]); return { registration: { domain, status: 'active' } }; },
  };
  window.DomainsAPI = window.__stubDomains;
  window.PlatformAPI = {
    baseUrl: () => '${ORIGIN}/v1/platform',
    appFlags: { has: () => false, load: async () => ({}) }, capabilities: { load: async () => ({}) },
    publication: { invoke: async (orgId, action) => { window.__calls.push([action]); return { value: { done: { email: true }, email: { address: '${ADDRESS}', domain: {} } } }; } },
  };
  window.Portal = { ui: { showToast() {} } };`;
const PAGE = `<!doctype html><html><head><script>${STUBS}</script>
  <script src="/libraries/setup-wizard/setup-wizard.js"></script><script src="/libraries/apps/settings/domains.js"></script></head>
  <body style="margin:0;font:16px sans-serif"><div class="gxs-step" style="height:860px;overflow:auto;display:flex;flex-direction:column"><div class="gxs-titlebar"><h2>Set up Communications</h2></div><div id="step" style="display:flex;flex-direction:column;flex:1 0 auto"></div></div></body></html>`;

async function open(viewport){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport });
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url()), name = url.pathname.split('/').pop();
    if (name === 'domains-api.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.DomainsAPI = window.__stubDomains;' });
    if (!FILES[name]) return route.fulfill({ contentType: 'text/html', body: PAGE });
    return route.fulfill({ contentType: 'text/javascript', body: file(name) });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.FirstMateDomainsSettings?.inline && window.FirstMateSetupWizard?.open);
  return { browser, page };
}
// Opens the email domain workflow in #step as the Communications setup does; window.__run settles with how it closed.
const start = (page, path = 'existing') => page.evaluate((path) => {
  window.__titles = []; window.__steps = 0; window.__flow = null; window.__ended = null;
  const host = document.getElementById('step');
  window.__run = window.FirstMateDomainsSettings.openForEmail({ orgId: 'org_1', path, container: host,
    setTitle: (text) => window.__titles.push(text), onStep: () => { window.__steps += 1; }, onOpen: (controller) => { window.__flow = controller; } })
    .then((ended) => { window.__ended = ended; return ended; });
}, path);
const shown = (page) => page.evaluate(() => ({
  title: window.__titles.at(-1), depth: window.__flow?.depth(),
  overPage: document.querySelectorAll('.fm-wizard-backdrop').length,
  chrome: document.querySelectorAll('#step .fm-wizard-head, #step .fm-wizard-rail, #step .fm-wizard-close, #step .dm-workspace-head').length,
  count: /STEP \d+ OF/i.test(document.getElementById('step').textContent),
  tips: [...document.querySelectorAll('#step .dm-tip')].map((node) => node.dataset.fmTooltip),
  back: !!document.querySelector('#step [data-fm-actions] [data-back]'),
}));

test('connecting your own domain is more pages of the setup: no rail or subtitles, tooltips, Back out to the choices (GP-207)', async () => {
  const { browser, page } = await open({ width: 433, height: 870 });
  try {
    await start(page);
    await page.waitForSelector('#step > .fm-wizard-inline[data-fm-wizard="domain-onboarding"] input[name="domain"]');
    const first = await shown(page);
    assert.equal(first.title, 'Connect your domain');
    assert.deepEqual({ ...first, title: undefined, tips: first.tips.length }, { title: undefined, depth: 1, overPage: 0, chrome: 0, count: false, tips: 1, back: true },
      'drawn in the step with no dialog, head, rail or subtitle; one tooltip; a Back that leads out');
    assert.equal(await page.locator('#step .dm-callout').count(), 0, 'the explanation is a tooltip now, not a box');

    // Continue connects the domain at once (no Review where nothing is bought) and shows the record to add.
    await page.fill('#step input[name="domain"]', 'acmeroofing.com');
    await page.click('#step [data-fm-actions] [data-next]');
    await page.waitForSelector('#step .dm-summary');
    const verify = await shown(page);
    assert.equal(verify.title, 'Verify the domain');
    assert.equal(verify.depth, 2);
    assert.equal(verify.chrome, 0);
    // GP-210: the steps for the domain's DNS host (GoDaddy here), a link to its DNS page, and copyable values named as
    // GoDaddy names its fields; the record's name without the domain GoDaddy adds itself (the full one in a tooltip).
    assert.equal(verify.tips.length, 2);
    assert.match(await page.locator('#step .dm-label').textContent(), /Add this TXT record at GoDaddy/);
    assert.equal(await page.locator('#step .dm-guide li').count(), 3);
    assert.equal(await page.locator('#step .dm-guide a').getAttribute('href'), 'https://dcc.godaddy.com/control/portfolio/acmeroofing.com/settings?tab=dns');
    assert.match(await page.locator('#step .dm-guide').textContent(), /Add New Record/);
    assert.deepEqual(await page.locator('#step .dm-summary [data-copy]').evaluateAll((nodes) => nodes.map((node) => node.dataset.copy)), ['_firstmate-verification', 'token123']);
    assert.match(await page.locator('#step .dm-summary').textContent(), /Name_firstmate-verification\s+Valuetoken123/);
    assert.ok(verify.tips.some((text) => text.includes('_firstmate-verification.acmeroofing.com')));
    assert.equal(await page.locator('#step [data-fm-actions] [data-resend]').count(), 0, 'values are copied from their rows');
    assert.deepEqual(await page.evaluate(() => window.__calls), [['connect', 'acmeroofing.com']]);

    // Back walks its pages, then out of it, as the phone's back does.
    await page.click('#step [data-fm-actions] [data-back]');
    await page.waitForSelector('#step input[name="domain"]');
    assert.equal(await page.inputValue('#step input[name="domain"]'), 'acmeroofing.com', 'what was typed is kept');
    assert.equal(await page.evaluate(() => window.__flow.back()), true);
    await page.waitForFunction(() => window.__ended !== null);
    assert.deepEqual(await page.evaluate(() => ({ reason: window.__ended.reason, left: document.querySelectorAll('#step .fm-wizard-inline').length })), { reason: 'back', left: 0 });
  } finally {
    await browser.close();
  }
});

test('a domain whose DNS host is unknown gets general steps and its nameserver (GP-210)', async () => {
  const { browser, page } = await open({ width: 433, height: 870 });
  try {
    await page.evaluate(() => { window.__dnsHost = { id: null, name: '', url: '', nameservers: ['ns1.smallhost.example'] }; });
    await start(page);
    await page.waitForSelector('#step input[name="domain"]');
    await page.fill('#step input[name="domain"]', 'acmeroofing.com');
    await page.click('#step [data-fm-actions] [data-next]');
    await page.waitForSelector('#step .dm-guide');
    assert.match(await page.locator('#step .dm-label').textContent(), /^Add this TXT record$/);
    const steps = await page.locator('#step .dm-guide li').allTextContents();
    assert.match(steps[0], /where you bought the domain/);
    assert.ok((await page.locator('#step .dm-guide .dm-tip').getAttribute('data-fm-tooltip')).includes('ns1.smallhost.example'), 'its nameserver is in a tooltip');
    assert.match(steps[1], /Add a new TXT record/);
    assert.equal(await page.locator('#step .dm-guide a').count(), 0);
    const fits = await page.evaluate(() => document.querySelector('#step .dm-summary').scrollWidth <= document.querySelector('#step .dm-summary').clientWidth);
    assert.ok(fits, 'the record fits the phone tray');
  } finally {
    await browser.close();
  }
});

test('a verified domain picks up at its address; saving it closes the workflow (done), with no Complete page', async () => {
  const { browser, page } = await open({ width: 1100, height: 870 });
  try {
    await page.evaluate(() => { window.__domains = [{ domain: 'acmeroofing.com', acquisition_type: 'existing', status: 'ready_to_connect', verified_at: '2026-11-24T00:00:00Z' }]; });
    await page.evaluate(() => {
      window.__titles = []; window.__ended = null;
      window.FirstMateDomainsSettings.openForEmail({ orgId: 'org_1', path: 'existing', domain: 'acmeroofing.com', container: document.getElementById('step'),
        setTitle: (text) => window.__titles.push(text), onOpen: (controller) => { window.__flow = controller; } }).then((ended) => { window.__ended = ended; });
    });
    await page.waitForSelector('#step input[name="default_email_local_part"]');
    assert.equal(await page.evaluate(() => window.__titles.at(-1)), 'Your email address');
    assert.equal(await page.locator('#step .dm-email-domain').textContent(), '@acmeroofing.com');
    await page.fill('#step input[name="default_email_local_part"]', 'office');
    await page.click('#step [data-fm-actions] [data-next]');
    await page.waitForFunction(() => window.__ended !== null);
    assert.deepEqual(await page.evaluate(() => ({ reason: window.__ended.reason, calls: window.__calls })), { reason: 'done', calls: [['attach', 'acmeroofing.com', 'office']] });
  } finally {
    await browser.close();
  }
});

test('Settings › Domains still opens the full-screen workflow', async () => {
  const { browser, page } = await open({ width: 1200, height: 900 });
  try {
    const dialog = await page.evaluate(() => {
      const handle = window.FirstMateDomainsSettings.open({ orgId: 'org_1', config: {} }, 'existing');
      const wizard = document.querySelector('[data-fm-wizard="domain-onboarding"]');
      const result = { backdrop: wizard.classList.contains('fm-wizard-backdrop'), rail: wizard.querySelectorAll('.fm-wizard-step').length > 0, head: !!wizard.querySelector('.dm-workspace-head h3') };
      handle.close();
      return result;
    });
    assert.deepEqual(dialog, { backdrop: true, rail: true, head: true });
  } finally {
    await browser.close();
  }
});

test('an address on the email choices wraps before its @, only where it does not fit (GP-207)', async () => {
  const { browser, page } = await open({ width: 900, height: 870 });
  try {
    await page.evaluate(async () => {
      const module = await import('/libraries/guided-experiences/comms-setup.js');
      const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
      module.mount(document.getElementById('step'), { esc, L: (key, fallback) => fallback, options: { only: 'email' }, setTitle() {}, change() {}, complete: async () => {} });
    });
    await page.waitForSelector('#step [data-gxc-address]');
    await page.click('#step [data-gxc-email]');
    await page.waitForSelector('#step [data-gxc-email-way="firstmate"]');
    // Three cards in a row are narrow: the FirstMate Mail address takes two rows, split at the @.
    await page.evaluate(() => { document.querySelector('#step .gxs-choices').style.cssText = 'display:grid;grid-template-columns:repeat(3,280px);gap:12px'; });
    const parts = (way) => page.evaluate((way) => [...document.querySelectorAll(`[data-gxc-email-way="${way}"] small .gxc-addr > span`)].map((node) => {
      const lines = node.getClientRects().length, box = node.getBoundingClientRect(); return { text: node.textContent, top: Math.round(box.top), lines };
    }), way);
    const mail = await parts('firstmate');
    assert.deepEqual(mail.map(({ text, lines }) => ({ text, lines })), [{ text: 'willowmarlintestco379222', lines: 1 }, { text: '@firstmatemail.com', lines: 1 }]);
    assert.ok(mail[1].top > mail[0].top, 'the @ starts the second row');
    const yours = await parts('existing');
    assert.equal(yours.length, 2);
    assert.equal(yours[0].top, yours[1].top, 'you@yourcompany.com fits, so it stays on one row');
  } finally {
    await browser.close();
  }
});

// GP-217: a search keeps the search bar and the cart on screen and waits only in the results; other endings and small
// variations follow as "More options" (only the available ones), each with the quote that priced it. The registrant
// page is filled from the signed-in person (an owner's level is 'owner', with super_admin among their access roles)
// and the company, and the phone reads as +1 (512) 555-0100.
test('searching a domain keeps the search bar, then offers more options; registrant details are filled in (GP-217)', async () => {
  const { browser, page } = await open({ width: 900, height: 870 });
  try {
    await page.evaluate(() => {
      window.__APP = { userOrgId: 'org_1', userId: 'user_1', userName: 'Dana Whitfield', userEmail: 'dana@acmeroofing.test' };
      window.PlatformAPI.orgs = { portalState: async () => ({ organization: { name: 'Acme Roofing' }, branch: { data: { name: 'Default Branch', contact: { phone: '512-555-0100', address: { address1: '600 Congress Ave', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } } } }) };
      window.PlatformAPI.users = { list: async () => ({ users: [
        { id: 'user_9', name: 'Other Admin', email: 'other@acmeroofing.test', org_permission_level: 'super_admin' },
        { id: 'user_1', name: 'Dana Whitfield', email: 'dana@acmeroofing.test', org_permission_level: 'owner', access_role_ids: ['super_admin'] },
      ] }) };
      window.__release = null;
      let quoteCount = 0;
      window.__stubDomains.quote = (orgId, domains) => {
        window.__calls.push(['quote', ...domains]);
        const quote = { id: `q${++quoteCount}`, items: domains.map((domain) => ({ domain, available: domain !== 'acmeroofing.com', price: domain.endsWith('.com') ? '25.00' : '30.00', premium: domain === 'theacmeroofing.com' })) };
        // The first search waits until the test lets it answer.
        if (quoteCount === 1) return new Promise((resolve) => { window.__release = () => resolve({ quote }); });
        return Promise.resolve({ quote });
      };
    });
    await start(page, 'register');
    await page.waitForSelector('#step form[data-search] input[name="domain"]');
    await page.fill('#step input[name="domain"]', 'acmeroofing.com');
    await page.click('#step form[data-search] [data-search-button]');
    await page.waitForSelector('#step [data-found] .dm-searching');
    const waiting = await page.evaluate(() => ({
      input: !!document.querySelector('#step form[data-search] input[name="domain"]'),
      value: document.querySelector('#step input[name="domain"]').value,
      button: document.querySelector('#step [data-search-button]').disabled,
      wholeForm: document.querySelectorAll('#step .dm-loading').length,
      text: /^Checking availability/.test(document.querySelector('#step [data-found]').textContent.trim()),
    }));
    assert.deepEqual(waiting, { input: true, value: 'acmeroofing.com', button: true, wholeForm: 0, text: true });

    await page.evaluate(() => window.__release());
    await page.waitForSelector('#step [data-found] .dm-more-head');
    assert.equal(await page.locator('#step [data-found] .dm-more-head').textContent(), 'Available instead', 'the name searched is taken');
    const toggles = () => page.locator('#step [data-found] [data-cart-toggle]').evaluateAll((nodes) => nodes.map((node) => node.dataset.cartToggle));
    assert.deepEqual(await toggles(), ['acmeroofing.net', 'acmeroofing.co', 'acmeroofing.org'], 'three show at first');
    assert.match(await page.locator('#step [data-see-more]').textContent(), /See 3 more/);
    await page.click('#step [data-see-more]');
    assert.equal(await page.locator('#step [data-see-more]').count(), 0);
    const offered = await toggles();
    assert.equal(offered.length, 6);
    assert.ok(offered.includes('getacmeroofing.com') && offered.includes('acmeroofingaustin.com'), offered.join(', '));
    assert.ok(!offered.includes('theacmeroofing.com'), 'premium names are not suggested');
    assert.equal(await page.evaluate(() => document.querySelector('#step [data-search-button]').disabled), false);

    await page.click('#step [data-cart-toggle="acmeroofing.org"]');
    await page.waitForSelector('#step [data-cart]');
    assert.match(await page.locator('#step [data-cart]').textContent(), /acmeroofing\.org/);
    assert.equal(await page.locator('#step [data-cart-remove]').getAttribute('data-cart-remove'), 'acmeroofing.org');

    await page.click('#step [data-fm-actions] [data-next]');
    await page.waitForSelector('#step input[name="first_name"]');
    const contact = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#step input[name]')].map((input) => [input.name, input.value])));
    assert.deepEqual({ first: contact.first_name, last: contact.last_name, org: contact.org_name, email: contact.email, phone: contact.phone, city: contact.city },
      { first: 'Dana', last: 'Whitfield', org: 'Acme Roofing', email: 'dana@acmeroofing.test', phone: '+1 (512) 555-0100', city: 'Austin' });
  } finally {
    await browser.close();
  }
});
