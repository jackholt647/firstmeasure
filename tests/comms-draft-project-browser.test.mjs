// GP-193: a new project is a draft with no id until its first save. Its Comms tab must still draw: Overview shows the
// empty channel cards (it was blank until the person switched views), and Calls shows the project's own empty list,
// never the whole company's call workspace. When the draft is saved the tab loads the project's data. Runs the real
// files in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const file = (name) => readFileSync(new URL(`../public/libraries/apps/comms/${name}`, import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><script>window.FirstMateEmbeddableApps={registerApp(app){window.__commsApp=app;}};
  window.__APP={userOrgId:'org_1'};window.__requests=[];
  window.CommsAPI={overview:(org,project)=>{window.__requests.push('overview:'+project);return Promise.resolve({overview:{channels:{}}});},customer:()=>new Promise(()=>{})};</script>
  <script src="/libraries/apps/comms/communications-ui.js"></script><script src="/libraries/apps/comms/workspace.js"></script><script src="/libraries/apps/comms/project.js"></script></head>
  <body style="margin:0"><div id="panel" style="height:600px;width:1100px"></div></body></html>`;

test('a draft project draws its Comms tab and loads once it is saved', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      const name = url.pathname.split('/').pop();
      return route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: file(name) });
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Portal.CommunicationsUI.cssLoaded());
    // The project window's host: a draft project has no id yet.
    await page.evaluate(() => {
      window.__draft = { title: '' };
      const host = { getProject: () => window.__draft };
      window.__comms = window.__commsApp.mount({ panelRoot: document.getElementById('panel'), host, project: window.__draft, active: true });
    });
    await page.waitForFunction(() => document.querySelector('[data-co-content] .fmco-cards'), null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__requests), [], 'nothing is read for a draft');
    const [search, settings] = await page.evaluate(() => ['.fmco-search', '[data-co-settings]'].map((q) => document.querySelector(q).getBoundingClientRect().height));
    assert.equal(settings, search, 'the settings button is as tall as the search box');

    await page.evaluate(() => document.querySelector('[data-co-tab=calls]').click());
    assert.equal(await page.evaluate(() => !!document.querySelector('[data-co-content] [data-co-calls-draft]')), true, 'Calls shows the project\'s empty list');
    assert.equal(await page.evaluate(() => !!document.querySelector('[data-co-content] .fmcm')), false, 'not the company call workspace');
    await page.evaluate(() => document.querySelector('[data-co-tab=overview]').click());
    assert.equal(await page.evaluate(() => !!document.querySelector('[data-co-content] .fmco-cards')), true);

    // The draft is saved (it gets its id in place): the next activation reads the project's data.
    await page.evaluate(() => { window.__draft.id = 'project_saved'; window.__comms.setActive(true); });
    await page.waitForFunction(() => window.__requests.includes('overview:project_saved'), null, { timeout: 5000 });
  } finally {
    await browser.close();
  }
});
