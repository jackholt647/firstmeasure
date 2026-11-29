import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Launch points for guided setups and every flow launch (docs/architecture/flows.md "Launch points", GP-324), against
// stubbed routes. A setup that names a `launch_point` offers itself (`guided`) before it plays:
// - alone (no flow tagged for the point), it plays as always, the held click goes through, and the point is not read;
// - another pick opens through the point's registered opener, else FirstMateAgenticFlow over the page; the setup does
//   not play and the held click is dropped;
// - the guided pick plays as before; a closed selector plays nothing; a replay plays the setup itself.
// And a flow's own point (`flow:<id>`, chooseFlow): alone it answers at once, with a tagged flow it reads the point.
// CHROME_PATH=... node --test tests/guided-launch-points-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://launch.test';
const ORG = 'org_gl';
const POINT = 'documents.setup';
const t = (key, text) => ({ key, text });
const SETUP = { id: 'documents.setup', version: 1, kind: 'modal', scope: 'organization', title: t('gx_ds_title', 'Set up documents'), tab: '', replayable: true, launch_point: POINT,
  variant: { id: 'a', bucket: 0.1, unit: 'organization:o' }, triggers: [{ kind: 'before_action', action: 'document.new', selector: '[data-new-doc]', once: true }],
  steps: [{ id: 'one', widget: 'module', title: t('gx_ds_one', 'One') }], completion: { action: null, screen: 'none', say: [], then: [{ resume: true }] }, progress: null };
const AGENTIC = { id: 'flow:documents_setup', kind: 'agentic', label: 'Set up documents (agent)', flow_id: 'documents_setup', source: 'library', version: 0, style: 'agentic_workspace', steps: 3, description: '', icon: '' };

async function openPage(browser, { tagged = {}, point = {} } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [], requests = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body><button type="button" data-new-doc>New</button></body></html>' });
    if (url.pathname.startsWith('/libraries/') && url.pathname.endsWith('.js')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(path.join(PUBLIC, url.pathname), 'utf8') });
    requests.push(`${route.request().method()} ${url.pathname}${url.search}`);
    if (url.pathname === `/v1/guided-experiences/organizations/${ORG}/experiences`) return json({ experiences: [SETUP], faqs: null });
    if (url.pathname.startsWith(`/v1/guided-experiences/organizations/${ORG}/experiences/`)) return json({ recorded: true, progress: null });
    if (url.pathname === `/v1/flows/organizations/${ORG}/launch-points`) return json({ launch_points: [], tagged });
    if (url.pathname.startsWith(`/v1/flows/organizations/${ORG}/launch-points/`)) {
      const id = decodeURIComponent(url.pathname.split('/launch-points/')[1]);
      return json({ point: { id, label: 'Set up documents' }, candidates: [], default_id: '', organization_default: null, platform_default: null, revision: 0, selector: false, can_set_default: true, ...(point[id] || {}) });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"ok":false}' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(({ ORG, ORIGIN }) => {
    window.__APP = { userOrgId: ORG, platformApiBase: `${ORIGIN}/v1/platform` };
    window.route = { project: 'p1', projectTab: 'docs' };
    window.Portal = { navigation: { read: () => window.route }, can: () => true, tabs: { activateTab() {} } };
    window.newClicks = 0; window.played = []; window.agentic = [];
    document.querySelector('[data-new-doc]').addEventListener('click', () => { window.newClicks++; });
    // What the agentic workspace would be: records how it was asked to open.
    window.FirstMateAgenticFlow = { open: (container, options) => { window.agentic.push({ container, options }); return { close() {} }; } };
  }, { ORG, ORIGIN });
  await page.addScriptTag({ url: `${ORIGIN}/libraries/guided-experiences/guided-experiences.js` });
  // The setup's player (guided-setup.js registers the real one): records that it played and completes.
  await page.evaluate(() => window.FirstMateGuides.registerKind('modal', async ({ experience }) => { window.played.push(experience.id); return { status: 'completed' }; }));
  await page.waitForFunction(() => window.FirstMateGuides.experiences().length === 1);
  return { page, errors, requests };
}
const settle = (page) => page.waitForTimeout(400);
const pointReads = (requests) => requests.filter((entry) => entry.includes('/launch-points/'));

test('guided setups ask their launch point; flows ask their own', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/srv/agents/cache/ms-playwright/chromium-1217/chrome-linux64/chrome', headless: true });
  try {
    // The setup alone: it plays as always, the held click goes through after it, and the point is never read.
    {
      const { page, errors, requests } = await openPage(browser);
      await page.click('[data-new-doc]');
      await page.waitForFunction(() => window.newClicks === 1);
      assert.deepEqual(await page.evaluate(() => window.played), ['documents.setup']);
      assert.deepEqual(pointReads(requests), [], 'one candidate: no read of the point');
      assert.ok(requests.includes(`GET /v1/flows/organizations/${ORG}/launch-points`), 'which points have tagged flows is read once');
      assert.equal(await page.locator('.fm-fl-backdrop').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // An agentic flow tagged for the point is the default: the point's opener opens it; nothing plays, the click is dropped.
    {
      const { page, errors, requests } = await openPage(browser, { tagged: { [POINT]: [AGENTIC.id] }, point: { [POINT]: { candidates: [AGENTIC], default_id: AGENTIC.id } } });
      await page.evaluate((POINT) => { window.opened = []; (window.__fmFlowLaunchOpeners ||= []).push([POINT, (candidate, context) => { window.opened.push({ candidate, context: { ...context, held: !!context.held } }); return true; }]); }, POINT);
      await page.click('[data-new-doc]');
      await page.waitForFunction(() => window.opened.length === 1);
      await settle(page);
      const opened = await page.evaluate(() => window.opened[0]);
      assert.equal(opened.candidate.id, AGENTIC.id);
      assert.equal(opened.candidate.flow_id, 'documents_setup');
      assert.equal(opened.context.experience_id, 'documents.setup');
      assert.equal(opened.context.point, POINT);
      assert.equal(opened.context.projectId, 'p1');
      assert.equal(opened.context.held, true, 'the opener is told of the held click');
      assert.deepEqual(await page.evaluate(() => window.played), [], 'the setup does not play');
      assert.equal(await page.evaluate(() => window.newClicks), 0, 'the held click is dropped');
      assert.deepEqual(await page.evaluate(() => window.agentic), []);
      assert.deepEqual(pointReads(requests), [`GET /v1/flows/organizations/${ORG}/launch-points/${POINT}?offered=guided`]);
      // Not done: the next New asks again.
      await page.click('[data-new-doc]');
      await page.waitForFunction(() => window.opened.length === 2);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // No opener registered: the agentic flow opens over the page on the project.
    {
      const { page, errors } = await openPage(browser, { tagged: { [POINT]: [AGENTIC.id] }, point: { [POINT]: { candidates: [AGENTIC], default_id: AGENTIC.id } } });
      await page.click('[data-new-doc]');
      await page.waitForFunction(() => window.agentic.length === 1);
      await settle(page);
      const { container, options } = await page.evaluate(() => window.agentic[0]);
      assert.equal(container, null);
      assert.deepEqual(options, { orgId: ORG, flowId: 'documents_setup', subject: { project_id: 'p1' } });
      assert.deepEqual(await page.evaluate(() => window.played), []);
      assert.equal(await page.evaluate(() => window.newClicks), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The guided setup is the default among several: it plays as before and the click goes through.
    {
      const { page, errors } = await openPage(browser, { tagged: { [POINT]: [AGENTIC.id] }, point: { [POINT]: { candidates: [AGENTIC], default_id: 'guided' } } });
      await page.click('[data-new-doc]');
      await page.waitForFunction(() => window.newClicks === 1);
      assert.deepEqual(await page.evaluate(() => window.played), ['documents.setup']);
      assert.deepEqual(await page.evaluate(() => window.agentic), []);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The dev selector: the guided setup is listed with what it is; Launch on it plays it; × plays nothing.
    {
      const { page, errors } = await openPage(browser, { tagged: { [POINT]: [AGENTIC.id] }, point: { [POINT]: { candidates: [AGENTIC], default_id: AGENTIC.id, selector: true } } });
      await page.click('[data-new-doc]');
      const guided = page.locator('.fm-fl-card[data-candidate="guided"]');
      await guided.waitFor();
      assert.match(await guided.innerText(), /Set up documents/);
      assert.match(await guided.innerText(), /Guided setup/);
      assert.match(await guided.innerText(), /Setup: documents\.setup/);
      assert.equal(await page.locator('.fm-fl-card[data-default="true"]').getAttribute('data-candidate'), AGENTIC.id);
      await guided.locator('[data-fl-launch]').click();
      await page.waitForFunction(() => window.newClicks === 1);
      assert.deepEqual(await page.evaluate(() => window.played), ['documents.setup']);
      await page.evaluate(() => { window.played = []; window.newClicks = 0; });
      // Played and done for this page's list now? It is replayable here, so ask again and close the selector.
      await page.evaluate(() => { window.FirstMateGuides.play('documents.setup', { force: true }).then((outcome) => { window.closedOutcome = outcome; }); });
      await page.locator('.fm-fl-backdrop [data-fl-close]').click();
      await page.waitForFunction(() => window.closedOutcome);
      assert.equal(await page.evaluate(() => window.closedOutcome.status), 'closed');
      assert.deepEqual(await page.evaluate(() => window.played), []);
      // A replay plays the setup itself, without asking.
      await page.evaluate(() => window.FirstMateGuides.play('documents.setup', { replay: true }));
      assert.deepEqual(await page.evaluate(() => window.played), ['documents.setup']);
      assert.equal(await page.locator('.fm-fl-backdrop').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // A flow's own point: alone it answers at once; with a flow tagged for it, the point is read and another may launch.
    {
      const other = { id: 'flow:quick_call', kind: 'call', label: 'Quick call', flow_id: 'quick_call', source: 'organization', version: 2, style: 'panel', steps: 2, description: '', icon: '' };
      const { page, errors, requests } = await openPage(browser, { tagged: { 'flow:call_script': [other.id] }, point: { 'flow:call_script': { candidates: [other], default_id: other.id } } });
      const alone = await page.evaluate(() => window.FirstMateFlowLaunch ? null : 'not loaded');
      if (alone) await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/launch.js` });
      const own = await page.evaluate((ORG) => window.FirstMateFlowLaunch.chooseFlow('intro_script', { orgId: ORG, label: 'Intro' }), ORG);
      assert.equal(own.id, 'flow:intro_script');
      assert.equal(own.flow_id, 'intro_script');
      assert.equal(own.is_default, true);
      assert.deepEqual(pointReads(requests), []);
      const picked = await page.evaluate((ORG) => window.FirstMateFlowLaunch.chooseFlow('call_script', { orgId: ORG }), ORG);
      assert.equal(picked.id, other.id);
      assert.deepEqual(pointReads(requests), [`GET /v1/flows/organizations/${ORG}/launch-points/flow%3Acall_script?offered=flow%3Acall_script`]);
      // A flow tagged with its own point's id is still one candidate.
      const { page: self, requests: selfRequests } = await openPage(browser, { tagged: { 'flow:solo': ['flow:solo'] } });
      if (await self.evaluate(() => !window.FirstMateFlowLaunch)) await self.addScriptTag({ url: `${ORIGIN}/libraries/flows/launch.js` });
      assert.equal((await self.evaluate((ORG) => window.FirstMateFlowLaunch.chooseFlow('solo', { orgId: ORG }), ORG)).id, 'flow:solo');
      assert.deepEqual(pointReads(selfRequests), []);
      assert.deepEqual(errors, []);
      await self.close();
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
