import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Flow launch points in the browser (libraries/flows/launch.js, docs/architecture/flows.md "Launch points", GP-320),
// against stubbed routes: without `selector` the default launches at once with no UI; with it the dev-only selector
// lists the candidates with what they are and the default marked, launches the one picked, makes one the
// organization's default (PUT with expected_revision) and answers null when closed (× or Escape, which a project
// window must not also see). If the server cannot answer, the first candidate launches.
// CHROME_PATH=... node --test tests/flow-launch-selector-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://launch.test';
const ORG = 'org_launch';
const POINT = 'documents.new_proposal';
const OFFERED = [
  { id: 'agentic', kind: 'agentic', flow_id: 'proposal_generate', label: 'Generate Proposal (agent)' },
  { id: 'stepped', kind: 'document_workflow', label: 'Step by step (the template\'s workflow)', steps: 6, style: 'document_stepper' }
];
const ORG_FLOW = { id: 'flow:proposal_quick', kind: 'workflow', label: 'Quick proposal', flow_id: 'proposal_quick', source: 'organization', version: 3, style: 'panel', steps: 2, description: 'An organization flow.', icon: '' };

async function openPage(browser, answer, { fail = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [], puts = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  let state = { ...answer };
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body><main>Documents</main></body></html>' });
    if (url.pathname === '/libraries/flows/launch.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(path.join(PUBLIC, 'libraries/flows/launch.js'), 'utf8') });
    if (url.pathname === `/v1/flows/organizations/${ORG}/launch-points/${POINT}`) {
      if (fail) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, message: 'Route GET:/v1/flows/... not found' }) });
      if (route.request().method() === 'PUT') {
        const body = JSON.parse(route.request().postData() || '{}');
        puts.push(body);
        state = { ...state, default_id: body.candidate_id, organization_default: { candidate_id: body.candidate_id, set_by_user_id: 'u1', set_at: '2026-11-29T00:00:00Z' }, revision: state.revision + 1 };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...state }) });
      }
      assert.equal(url.searchParams.get('offered'), 'agentic,stepped', 'the caller\'s candidate ids are sent in order');
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...state }) });
    }
    if (url.pathname === `/v1/flows/organizations/${ORG}/flows/proposal_generate`) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, flow: { id: 'proposal_generate', kind: 'agentic', version: 0, definition: { style: { id: 'agentic_workspace' }, steps: [{}, {}, {}, {}] } } }) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/launch.js` });
  // A project window closes on Escape from its own listener: the selector must keep Escape to itself.
  await page.evaluate(() => { window.__windowEscapes = 0; document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.__windowEscapes++; }); });
  return { page, errors, puts };
}
const choose = (page) => page.evaluate(({ ORG, POINT, OFFERED }) => { window.__choice = window.FirstMateFlowLaunch.choose(POINT, { orgId: ORG, candidates: OFFERED, context: { subtitle: 'Smith roof' } }).then((value) => (window.__chosen = value, value)); return true; }, { ORG, POINT, OFFERED });
const chosen = (page) => page.evaluate(() => window.__choice);
const answer = (extra = {}) => ({ point: { id: POINT, label: 'New proposal' }, candidates: [ORG_FLOW], default_id: 'agentic', organization_default: null, platform_default: 'agentic', revision: 2, selector: false, can_set_default: true, ...extra });

test('flow launch: the default without UI, the dev-only selector, make default, close', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/srv/agents/cache/ms-playwright/chromium-1217/chrome-linux64/chrome', headless: true });
  try {
    // Not the development tools audience: the default, at once, and nothing drawn.
    {
      const { page, errors } = await openPage(browser, answer({ default_id: 'flow:proposal_quick' }));
      await choose(page);
      const result = await chosen(page);
      assert.equal(result.id, 'flow:proposal_quick');
      assert.equal(result.is_default, true);
      assert.equal(await page.locator('.fm-fl-backdrop').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The server cannot answer (route not on this host yet): the first candidate, no UI.
    {
      const { page } = await openPage(browser, answer(), { fail: true });
      await choose(page);
      const result = await chosen(page);
      assert.equal(result.id, 'agentic');
      assert.equal(result.source, 'caller');
      await page.close();
    }
    // The selector: candidates in order (the caller's, then the organization's), what each is, the default marked.
    {
      const { page, errors, puts } = await openPage(browser, answer({ selector: true }));
      await choose(page);
      const dialog = page.locator('.fm-fl[role="dialog"]');
      await dialog.waitFor();
      assert.deepEqual(await page.locator('[data-candidate]').evaluateAll((cards) => cards.map((card) => card.dataset.candidate)), ['agentic', 'stepped', 'flow:proposal_quick']);
      assert.equal(await page.locator('[data-candidate][data-default="true"]').getAttribute('data-candidate'), 'agentic');
      assert.match(await dialog.innerText(), /New proposal/);
      assert.match(await dialog.innerText(), /Smith roof/);
      assert.match(await dialog.innerText(), /Platform default/);
      // The caller's flow candidate is described from the flow itself: its style and steps.
      await page.waitForFunction(() => /agentic_workspace/.test(document.querySelector('[data-candidate="agentic"]')?.textContent || ''));
      const agentic = await page.locator('[data-candidate="agentic"]').innerText();
      assert.match(agentic, /Agentic/); assert.match(agentic, /Steps: 4/); assert.match(agentic, /Offered by the app/);
      const stepped = await page.locator('[data-candidate="stepped"]').innerText();
      assert.match(stepped, /Document workflow/); assert.match(stepped, /document_stepper/); assert.match(stepped, /Steps: 6/);
      const own = await page.locator('[data-candidate="flow:proposal_quick"]').innerText();
      assert.match(own, /This organization's flow/); assert.match(own, /v3/);
      // The default has no "Make default"; the others do.
      assert.equal(await page.locator('[data-candidate="agentic"] [data-fl-default]').count(), 0);
      // Make the stepped workflow this organization's default.
      await page.locator('[data-candidate="stepped"] [data-fl-default]').click();
      await page.waitForFunction(() => document.querySelector('[data-candidate="stepped"]')?.dataset.default === 'true');
      assert.deepEqual(puts, [{ candidate_id: 'stepped', expected_revision: 2 }]);
      assert.match(await dialog.innerText(), /This organization's default/);
      assert.match(await page.locator('[data-fl-note]').innerText(), /Saved/);
      // Launch the organization's flow.
      await page.locator('[data-candidate="flow:proposal_quick"] [data-fl-launch]').click();
      const result = await chosen(page);
      assert.equal(result.id, 'flow:proposal_quick');
      assert.equal(result.flow_id, 'proposal_quick');
      assert.equal(result.is_default, false);
      assert.equal(await page.locator('.fm-fl-backdrop').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // Closing: × and Escape answer null; Escape does not reach the page's own listeners.
    {
      const { page } = await openPage(browser, answer({ selector: true }));
      await choose(page);
      await page.locator('[data-fl-close]').click();
      assert.equal(await chosen(page), null);
      await choose(page);
      await page.locator('.fm-fl').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await chosen(page), null);
      assert.equal(await page.evaluate(() => window.__windowEscapes), 0);
      // Without company settings, "Make default" is offered but disabled.
      await page.close();
      const limited = await openPage(browser, answer({ selector: true, can_set_default: false }));
      await choose(limited.page);
      await limited.page.locator('.fm-fl').waitFor();
      assert.equal(await limited.page.locator('[data-candidate="stepped"] [data-fl-default]').isDisabled(), true);
      await limited.page.close();
    }
  } finally {
    await browser.close();
  }
});
