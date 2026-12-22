import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// An app that opens with the assistant (GP-727, docs/architecture/assistant-dock.md): `dock.setDefault(tab, true)` opens
// it when that app opens, docked beside the page or in the classic tray, and leaving the app closes it again. The top bar
// button closes it there, and that close is kept for the app, so it does not open again the next time.
const PAGE = `<!doctype html><html><body style="margin:0"><div style="display:flex;height:100vh">
  <nav id="side" style="width:220px;flex:none;background:#eee"></nav>
  <main class="main" style="flex:1;min-width:0;overflow:hidden;display:flex;flex-direction:column">
    <div id="platformTopbar" style="height:46px;flex:none"><span id="platformAssistantSlot"><button id="platformAssistantBtn">AI</button></span></div>
    <div id="mainPanels" style="flex:1;min-height:0;overflow:auto;padding:12px">
      <section class="fm-tabpanel active" id="tab_crm" style="height:700px"><header data-app-header style="height:48px">CRM</header><div style="height:600px">Leads</div></section>
      <section class="fm-tabpanel" id="tab_feedback" style="height:700px;display:none"><header data-app-header style="height:48px">Feedback</header><div style="height:600px">Responses</div></section>
    </div>
  </main></div></body></html>`;

for (const side of ['right', 'tray']) {
  test(`an app that opens with the assistant opens it, and the person's close is kept (${side})`, async () => {
    const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('https://assistant.test/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(`../../${path.slice(1)}`, import.meta.url)) });
        return route.fulfill({ contentType: 'text/html', body: PAGE });
      });
      await page.goto('https://assistant.test/');
      await page.evaluate((side) => {
        window.__APP = { userOrgId: 'org' };
        window.Portal = { capabilities: { current: () => ({}), value: (key, fallback) => key === 'platform.assistant_side' ? side : fallback } };
        const thread = { id: 'main' };
        window.AssistantAPI = { context: async () => ({ main_thread: thread, threads: [thread], agents: [], dashboard: [] }), thread: async () => ({ thread, messages: [] }) };
        window.openTab = (id) => {
          for (const panel of document.querySelectorAll('.fm-tabpanel')) { const on = panel.id === `tab_${id}`; panel.classList.toggle('active', on); panel.style.display = on ? '' : 'none'; }
          window.dispatchEvent(new CustomEvent('fm:portal-tab:activated', { detail: { id } }));
        };
      }, side);
      for (const file of ['window-manager/window-manager.js', 'doc-markdown/firstmate-markdown.js', 'platform-assistant/platform-assistant.js']) await page.addScriptTag({ url: `/libraries/${file}` });
      const isOpen = () => page.evaluate(() => PlatformAssistant.isOpen());
      const open = async (tab) => { await page.evaluate((tab) => openTab(tab), tab); await page.waitForTimeout(60); };
      assert.equal(await page.evaluate(() => PlatformAssistant.dock.side()), side);

      await page.evaluate(() => PlatformAssistant.dock.setDefault('feedback', true));
      await open('crm');
      assert.equal(await isOpen(), false, 'an app without a default leaves it closed');
      await open('feedback');
      assert.equal(await isOpen(), true, 'opens with the app');
      await open('crm');
      assert.equal(await isOpen(), false, 'leaving the app closes it');
      await open('feedback');
      assert.equal(await isOpen(), true);
      // The agent button closes it, and that is kept for the app.
      await page.evaluate(() => PlatformAssistant.dock.toggle());
      assert.equal(await isOpen(), false);
      assert.equal(await page.evaluate(() => localStorage.getItem('fma:dock:open:feedback')), '0');
      await open('crm'); await open('feedback');
      assert.equal(await isOpen(), false, 'stays closed once the person closed it there');
      // Declared while the app is already showing (its code loads when it is first opened): it opens then.
      await page.evaluate(() => { localStorage.removeItem('fma:dock:open:feedback'); });
      await page.evaluate(() => PlatformAssistant.dock.setDefault('feedback', true)); await page.waitForTimeout(60);
      assert.equal(await isOpen(), true);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}
