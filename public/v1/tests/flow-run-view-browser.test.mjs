import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The run viewer in the browser (libraries/flows/run-view.js, docs/architecture/flows.md "Reading a run back"), against
// stubbed routes: a run reads back as question -> answer per step with who, when, the visit and the outcome; it opens as a
// window when the page is wide and as a bottom tray when it is narrow (the overlay's own size); Escape and the backdrop
// close it; the latest run about a visit is asked for by flow and subject; none yet says so; the catalog widget
// `flow.run_view` shows a card whose View answers opens the same read-back.
// CHROME_PATH=... node --test tests/flow-run-view-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://runview.test';
const ORG = 'org_runview';
const READBACK = {
  run: { id: 'flowrun_1', flow_id: 'sales_dispo', flow_version: 1, status: 'done', step_id: 'tactics', started_at: '2026-12-07T15:10:00.000Z', finished_at: '2026-12-07T15:40:00.000Z' },
  flow: { id: 'sales_dispo', name: 'Sales disposition', kind: 'workflow', icon: 'fa-handshake', color: '' },
  by: { id: 'u_rep', name: 'Sam Lee' },
  subject: { project: { id: 'project_a', title: 'Stone roof' }, event: { id: 'visit_1', title: 'Sales visit', start: '2026-12-07T15:00:00.000Z' } },
  outcome: { id: 'sold', label: 'Sold', color: '#12b76a' },
  steps: [
    { id: 'proposed', title: 'The proposal', answers: [{ key: 'proposed', label: 'Did you present a proposal?', kind: 'choice', input: 'select', value: 'yes', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] },
    { id: 'amount', title: 'The price', answers: [{ key: 'amount', label: 'Proposal amount', kind: 'ask', input: 'money', value: 18250 }, { key: 'deposit', label: 'Deposit taken?', kind: 'ask', input: 'yes_no', value: true }] },
    { id: 'tactics', title: 'How it went', answers: [
      { key: 'tactics', label: 'Tactics used', kind: 'ask', input: 'multi', value: ['urgency', 'financing'], options: [{ id: 'urgency', label: 'Urgency' }, { id: 'financing', label: 'Financing' }] },
      { key: 'notes', label: 'Notes', kind: 'ask', input: 'paragraph', value: '<b>Wants it</b> before winter.\nCall Tuesday.' },
      { key: 'phone', label: 'Best number', kind: 'ask', input: 'phone', value: '(555) 010-2000' }] }
  ]
};

async function openPage(browser, viewport) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body><main><button id="opener">Dispo done</button><div id="tile" style="width:320px;height:240px"></div></main></body></html>' });
    if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: url.pathname.endsWith('.json') ? 'application/json' : 'text/javascript', body: await readFile(path.join(PUBLIC, url.pathname), 'utf8') });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(({ READBACK, ORG }) => {
    window.__APP = { userOrgId: ORG, userId: 'u_manager' };
    window.__requests = []; window.__reads = [];
    window.PlatformAPI = {
      baseUrl: () => `${location.origin}/v1/platform`,
      request: async (url) => {
        window.__requests.push(url);
        const { pathname, searchParams } = new URL(url);
        if (pathname === `/v1/flows/organizations/${ORG}/runs/flowrun_1/readback`) return { ok: true, readback: READBACK };
        if (pathname === `/v1/flows/organizations/${ORG}/readback`) return { ok: true, readback: searchParams.get('event_id') === 'visit_1' ? READBACK : null };
        throw new Error('This run does not exist.');
      },
      publication: { read: async (org, source) => { window.__reads.push({ org, source }); return { status: 'ready', value: source.args?.flow_id === 'sales_dispo' ? READBACK : null }; } }
    };
  }, { READBACK, ORG });
  await page.addScriptTag({ url: `${ORIGIN}/libraries/flows/run-view.js` });
  return { page, errors };
}
const sheetBox = (page) => page.locator('.fm-run-view-sheet').boundingBox();

test('run viewer: question and answer read-back, window or tray by size, latest by subject, widget card', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
  try {
    // Wide: a window in the middle, with the whole read-back.
    {
      const { page, errors } = await openPage(browser, { width: 1280, height: 800 });
      await page.focus('#opener');
      await page.evaluate(() => { window.__view = window.FirstMateFlowRunView.open({ runId: 'flowrun_1' }); });
      const dialog = page.getByRole('dialog', { name: 'Sales disposition' });
      await dialog.waitFor();
      assert.equal(await dialog.locator('[data-run-who]').innerText(), `Sam Lee · ${await page.evaluate(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2026-12-07T15:40:00.000Z')))}`);
      assert.match(await dialog.locator('[data-run-about]').innerText(), /^Sales visit, .+ · Stone roof$/);
      assert.equal(await dialog.locator('[data-outcome="sold"]').innerText(), 'Sold');
      assert.deepEqual(await dialog.locator('.fm-run-view-step h3').allInnerTexts(), ['THE PROPOSAL', 'THE PRICE', 'HOW IT WENT'], 'step titles (drawn upper case)');
      const rows = await dialog.locator('.fm-run-view-row').evaluateAll((nodes) => nodes.map((node) => [node.querySelector('dt').textContent, node.querySelector('dd').textContent]));
      assert.deepEqual(rows, [
        ['Did you present a proposal?', 'Yes'],
        ['Proposal amount', '$18,250.00'],
        ['Deposit taken?', 'Yes'],
        ['Tactics used', 'Urgency and Financing'],
        ['Notes', '<b>Wants it</b> before winter.\nCall Tuesday.'],
        ['Best number', '(555) 010-2000']
      ]);
      assert.equal(await dialog.locator('dd b').count(), 0, 'answers are text, never markup');
      assert.equal(await dialog.locator('[data-key="phone"] a').getAttribute('href'), 'tel:5550102000');
      // A window: narrower than the page, off the bottom edge; question and answer side by side.
      const box = await sheetBox(page);
      assert.ok(box.width <= 640 && box.y > 0 && box.y + box.height < 800, `a centered window (${JSON.stringify(box)})`);
      const row = await dialog.locator('[data-key="amount"]').evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length);
      assert.equal(row, 2);
      // Escape closes it and gives focus back.
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.fm-run-view-overlay').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // Narrow: a bottom tray across the whole width; the backdrop closes it.
    {
      const { page, errors } = await openPage(browser, { width: 390, height: 800 });
      await page.evaluate(() => window.FirstMateFlowRunView.open({ runId: 'flowrun_1' }));
      await page.getByRole('dialog', { name: 'Sales disposition' }).waitFor();
      const box = await sheetBox(page);
      assert.equal(Math.round(box.width), 390);
      assert.equal(Math.round(box.y + box.height), 800, 'a tray sits on the bottom edge');
      assert.equal(await page.locator('[data-key="amount"]').evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1, 'question above answer');
      await page.mouse.click(195, 20);
      assert.equal(await page.locator('.fm-run-view-overlay').count(), 0);
      // The same page widened: the overlay follows its own size, so it is a window again.
      await page.setViewportSize({ width: 1100, height: 800 });
      await page.evaluate(() => window.FirstMateFlowRunView.open({ runId: 'flowrun_1' }));
      await page.getByRole('dialog', { name: 'Sales disposition' }).waitFor();
      assert.ok((await sheetBox(page)).width <= 640);
      await page.keyboard.press('Escape');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The latest run about a visit, by flow and subject; none yet says so; a failure says why.
    {
      const { page, errors } = await openPage(browser, { width: 1280, height: 800 });
      await page.evaluate(() => window.FirstMateFlowRunView.open({ flowId: 'sales_dispo', projectId: 'project_a', eventId: 'visit_1' }));
      await page.getByRole('dialog', { name: 'Sales disposition' }).waitFor();
      const asked = new URL(await page.evaluate(() => window.__requests.at(-1)));
      assert.deepEqual(Object.fromEntries(asked.searchParams), { flow_id: 'sales_dispo', project_id: 'project_a', event_id: 'visit_1' });
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.FirstMateFlowRunView.open({ flowId: 'sales_dispo', projectId: 'project_a', eventId: 'visit_2' }));
      await page.locator('[data-run-none]').waitFor();
      assert.equal(await page.locator('[data-run-none]').innerText(), 'This hasn’t been done yet.');
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.FirstMateFlowRunView.open({ runId: 'flowrun_other' }));
      await page.getByText('This run does not exist.').waitFor();
      await page.keyboard.press('Escape');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The catalog widget: a card with the outcome, who and when and the first answers; View answers opens the read-back.
    {
      const { page, errors } = await openPage(browser, { width: 1280, height: 800 });
      await page.addScriptTag({ url: `${ORIGIN}/libraries/platform-widgets/runtime.js` });
      await page.evaluate(async (ORG) => {
        window.__tile = window.FirstMateWidgets.mount(document.querySelector('#tile'), { id: 'flow.run_view', version: '1', target: { scope: 'project', organizationId: ORG, projectId: 'project_a' }, config: { flow_id: 'sales_dispo', event_id: 'visit_1' } }, { surface: 'project' });
        await window.__tile.ready;
      }, ORG);
      const card = page.locator('#tile .fm-run-card');
      await card.locator('[data-outcome="sold"]').waitFor();
      const reads = await page.evaluate(() => window.__reads.map((entry) => entry.source.args || null));
      assert.deepEqual(reads.at(-1), { flow_id: 'sales_dispo', event_id: 'visit_1' }, 'the card reads with its own config');
      assert.equal(await card.locator('.fm-run-card-preview dd').first().innerText(), 'Yes');
      const before = await page.evaluate(() => window.__requests.length);
      await card.getByRole('button', { name: 'View answers' }).click();
      await page.getByRole('dialog', { name: 'Sales disposition' }).waitFor();
      assert.equal(await page.evaluate(() => window.__requests.length), before, 'the card hands over what it read');
      await page.keyboard.press('Escape');
      // A flow with no finished run yet.
      await page.evaluate(async (ORG) => {
        window.__tile.destroy();
        window.__tile = window.FirstMateWidgets.mount(document.querySelector('#tile'), { id: 'flow.run_view', version: '1', target: { scope: 'project', organizationId: ORG, projectId: 'project_a' }, config: { flow_id: 'other_flow', empty_text: 'No dispo yet' } }, { surface: 'project' });
        await window.__tile.ready;
      }, ORG);
      await page.locator('#tile').getByText('No dispo yet').waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});
