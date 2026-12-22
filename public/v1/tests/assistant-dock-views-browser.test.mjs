import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// A view that opens the assistant (GP-732, docs/architecture/assistant-dock.md): `dock.setView` opens it with the view,
// docked or in the classic tray, keeps the person's own close for that view, and closes only what a view opened.
const PAGE = `<!doctype html><html><body style="margin:0"><div style="display:flex;height:100vh">
  <main class="main" style="flex:1;min-width:0;overflow:hidden;display:flex;flex-direction:column">
    <div id="platformTopbar" style="height:46px;flex:none"><span id="platformAssistantSlot"><button id="platformAssistantBtn">AI</button></span></div>
    <div id="mainPanels" style="flex:1;min-height:0;overflow:auto">
      <section class="fm-tabpanel active" id="tab_crm" style="height:700px"><header data-app-header style="height:48px">CRM</header><div style="height:600px">Leads</div></section>
      <section class="fm-tabpanel" id="tab_money" style="height:700px;display:none"><header data-app-header style="height:48px">Money</header><div style="height:600px">Bills</div></section>
    </div>
  </main></div></body></html>`;

for (const side of ['left', 'tray']) test(`the assistant opens with a view that says so (${side})`, async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://assistant.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(`../../${path.slice(1)}`, import.meta.url)) });
      return route.fulfill({ contentType: 'text/html', body: PAGE });
    });
    const load = async () => {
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
    };
    const view = async (id, open = false, options = {}) => { await page.evaluate(([id, open, options]) => PlatformAssistant.dock.setView('crm', id, open, options), [id, open, options]); await page.waitForTimeout(60); };
    const tab = async (id) => { await page.evaluate((id) => openTab(id), id); await page.waitForTimeout(60); };
    const toggle = async () => { await page.evaluate(() => PlatformAssistant.dock.toggle()); await page.waitForTimeout(60); };
    const isOpen = () => page.evaluate(() => PlatformAssistant.isOpen());

    await load();
    await view('leads'); assert.equal(await isOpen(), false, 'a view without the setting opens nothing');
    await view('dash', true); assert.equal(await isOpen(), true, 'the Dashboard opens it');
    await view('leads'); assert.equal(await isOpen(), false, 'and it closes again with it, unused');
    await view('dash', true);
    await tab('money'); assert.equal(await isOpen(), false, 'another app');
    await tab('crm'); assert.equal(await isOpen(), true, 'back on the Dashboard');
    // Used, it stays for the next view.
    await page.locator('.fma-drawer textarea').first().press('a');
    await view('leads'); assert.equal(await isOpen(), true, 'a conversation in use is not closed');
    await toggle(); assert.equal(await isOpen(), false);
    // Closed on the Dashboard it stays closed there, also after a reload, until the setting is saved again.
    await view('dash', true); assert.equal(await isOpen(), true, 'closing it on another view is not closing it here');
    await toggle();
    await view('leads'); await view('dash', true); assert.equal(await isOpen(), false, 'closed by the person on this view');
    await load();
    await view('dash', true); assert.equal(await isOpen(), false, 'kept in this browser');
    await view('dash', true, { forget: true }); assert.equal(await isOpen(), true, 'the setting was just turned on');
    // Opened by the person on a view without the setting, it stays from view to view.
    await view('leads'); assert.equal(await isOpen(), false);
    await toggle(); await view('contacts'); assert.equal(await isOpen(), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
