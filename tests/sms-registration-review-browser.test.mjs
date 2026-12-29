// GP-151: the registration's Review step. Its missing-field list is a failure message: it shows only after Submit
// Registration was pressed with something missing, never on arrival. The phone number is a narrow column (one heading,
// the number, "Add another number") beside the business and contact. Runs the real workflow (setup-wizard.js +
// sms-registration.js) in Chromium against stubbed messaging endpoints; nothing is submitted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const lib = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
// What the server says goes to the carriers (GP-747), above the one checkbox that agrees to it.
const AGREEMENT = JSON.parse(readFileSync(new URL('../public/v1/tests/fixtures/sms-agreement.json', import.meta.url), 'utf8'));
const ORIGIN = 'https://fm.test';
const PROFILE = {
  id: 'sms_profile_test',
  brand: { companyName: 'GP151 Roofing LLC', displayName: 'GP151 Roofing', website: 'https://example.com', firstName: 'Sandbox', lastName: 'Tester' },
  campaign: { selectedNumber: '+12062041000' },
  provider_refs: { mock_phone_number: '+12062041000' },
  agreement: AGREEMENT
};

const review = (page) => page.evaluate(() => {
  const box = (selector) => { const rect = document.querySelector(selector)?.getBoundingClientRect(); return rect && { left: rect.left, right: rect.right, top: rect.top, width: rect.width }; };
  const number = document.querySelector('.sms-review-number');
  return {
    checklist: document.querySelector('[data-sms-summary-checklist]')?.textContent || null,
    stepErrors: document.querySelector('[data-sms-step-errors]')?.textContent || '',
    note: document.querySelector('[data-fm-note]')?.textContent || '',
    headings: [...(number?.querySelectorAll('h4, .sms-final-row span') || [])].map((el) => el.textContent.trim()),
    addInside: !!number?.querySelector('[data-sms-fix-step="number"]'),
    addElsewhere: document.querySelectorAll('.sms-workspace [data-sms-fix-step="number"]').length - (number?.querySelectorAll('[data-sms-fix-step="number"]').length || 0),
    number: box('.sms-review-number'),
    contact: box('.sms-review-facts > :nth-child(2)'),
    program: box('.sms-program')
  };
});

test('the Review step lists missing fields only after a failed submit, with the number beside the contact', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const submits = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>' });
      if (url.pathname.endsWith('/sms/setup')) return route.fulfill({ json: { profiles: [PROFILE], telnyx: {} } });
      if (/submit-(brand|campaign)/.test(url.pathname)) { submits.push(url.pathname); return route.fulfill({ status: 500, json: {} }); }
      if (/\/sms\/compliance-profiles(\/[^/]+)?$/.test(url.pathname) && method !== 'GET') {
        return route.fulfill({ status: method === 'POST' ? 201 : 200, json: { profile: { ...PROFILE, ...JSON.parse(request.postData() || '{}'), id: PROFILE.id } } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${ORIGIN}/`);
    await page.addScriptTag({ content: lib('setup-wizard/setup-wizard.js') });
    await page.addScriptTag({ content: lib('flows/sms-agreement.js') });
    await page.addScriptTag({ content: lib('apps/settings/sms-registration.js') });
    await page.evaluate(() => { window.FirstMateSmsRegistration.open({ orgId: 'org_test' }); });
    const wizard = page.locator('[data-fm-wizard="sms-workflow"]');
    await wizard.locator('[data-fm-step="summary"]').click();
    await wizard.locator('#smsSubmitMock').waitFor();

    let now = await review(page);
    assert.equal(now.checklist, null, 'no missing-field message before Submit Registration is pressed');
    assert.equal(now.stepErrors, '');
    assert.doesNotMatch(now.note, /missing|finish/i, 'the footer does not list missing fields yet either');
    assert.deepEqual(now.headings, ['Phone number'], 'the number column has one heading, not a second "Phone number" label');
    assert.equal(now.addInside, true, '"Add another number" sits inside the number column');
    assert.equal(now.addElsewhere, 0);
    assert.ok(now.contact.right <= now.number.left && Math.abs(now.number.top - now.contact.top) < 1, 'number and contact share a row');
    assert.ok(now.number.width <= 260 && now.number.width < now.contact.width, `the number column is narrow (${now.number.width}px)`);

    // GP-187: Submit looks unavailable while something is missing, but stays clickable so the click can say what.
    const gate = await wizard.locator('#smsSubmitMock').evaluate((el) => ({ disabled: el.disabled, aria: el.getAttribute('aria-disabled'), opacity: getComputedStyle(el).opacity }));
    assert.deepEqual({ disabled: gate.disabled, aria: gate.aria }, { disabled: false, aria: 'true' });
    assert.ok(Number(gate.opacity) < 1, `Submit is grayed out (opacity ${gate.opacity})`);

    await wizard.locator('#smsSubmitMock').click({ force: true }); // aria-disabled reads as "not enabled" to Playwright
    await wizard.locator('[data-sms-summary-checklist]').waitFor();
    now = await review(page);
    assert.match(now.checklist, /missing field/, 'a failed submit lists what is missing');
    assert.match(now.checklist, /tick the box to agree/);
    assert.equal(now.stepErrors, '', 'the list shows once, not again as step errors');
    assert.deepEqual(submits, [], 'nothing was submitted');

    await page.setViewportSize({ width: 600, height: 900 });
    now = await review(page);
    assert.ok(now.program.top > now.number.top, 'what goes to the carriers is under the number');
  } finally {
    await browser.close();
  }
});

// GP-187: a state saved as a name ("Texas", from the company's address) became stateFormat at submit. The wizard turns
// it into the code, offers a list, catches a bad ZIP on the Contact page, and ungrays Submit once the review is complete.
test('State is a list of codes, formats are checked on Contact, and Submit ungrays when the review is complete', async () => {
  const full = { ...PROFILE, brand: { ...PROFILE.brand, ein: '12-3456789', street: '600 Congress Avenue', city: 'Austin', state: 'Texas', postalCode: '78701', email: 'office@example.com', phone: '+12345678900' }, hosted_policy_pages: { privacy: 'https://example.com/privacy', terms: 'https://example.com/terms' } };
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const saved = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>' });
      if (url.pathname.endsWith('/sms/setup')) return route.fulfill({ json: { profiles: [full], telnyx: {} } });
      if (/submit-(brand|campaign)/.test(url.pathname)) return route.fulfill({ status: 500, json: {} });
      if (/\/sms\/compliance-profiles(\/[^/]+)?$/.test(url.pathname) && method !== 'GET') {
        const body = JSON.parse(request.postData() || '{}');
        saved.push(body);
        return route.fulfill({ status: method === 'POST' ? 201 : 200, json: { profile: { ...full, ...body, id: full.id } } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${ORIGIN}/`);
    await page.addScriptTag({ content: lib('setup-wizard/setup-wizard.js') });
    await page.addScriptTag({ content: lib('flows/sms-agreement.js') });
    await page.addScriptTag({ content: lib('apps/settings/sms-registration.js') });
    await page.evaluate(() => { window.FirstMateSmsRegistration.open({ orgId: 'org_test' }); });
    const wizard = page.locator('[data-fm-wizard="sms-workflow"]');
    await wizard.locator('[data-fm-step="contact"]').click();
    const state = wizard.locator('select[data-sms-field="brand.state"]');
    await state.waitFor();
    assert.equal(await state.inputValue(), 'TX', '"Texas" shows as Texas (TX) in the state list');

    const zip = wizard.locator('[data-sms-field="brand.postalCode"]');
    await zip.fill('7870');
    await zip.dispatchEvent('change');
    await wizard.locator('#smsNext').click();
    assert.match(await wizard.locator('[data-sms-step-errors]').textContent(), /ZIP code/, 'a short ZIP stops the Contact page');
    await zip.fill('78701');
    await zip.dispatchEvent('change');

    await wizard.locator('[data-fm-step="summary"]').click();
    const submit = wizard.locator('#smsSubmitMock');
    await submit.waitFor();
    assert.equal(await submit.getAttribute('aria-disabled'), 'true', 'grayed until the consent box is ticked');
    await wizard.locator('[data-sms-flow-ack]').check();
    await page.waitForFunction(() => !document.querySelector('#smsSubmitMock')?.hasAttribute('aria-disabled'));
    assert.equal(await submit.evaluate((el) => getComputedStyle(el).opacity), '1');
    assert.ok(saved.length === 0 || saved.every((body) => !body.brand || body.brand.state === 'TX'), 'every save sends the code');
  } finally {
    await browser.close();
  }
});
