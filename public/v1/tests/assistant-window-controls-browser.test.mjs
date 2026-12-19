import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// The page's assistant in full screen is a window (GP-678, docs/architecture/assistant-dock.md "In its own window"):
// full screen, filling the content area, floating or minimized, and Dock puts it back in its column in the app, never
// at the edge of the page. Opening it while it is minimized docks it.
const PAGE = `<!doctype html><html><body style="margin:0"><div style="display:flex;height:100vh">
  <nav id="side" style="width:220px;flex:none;background:#eee"></nav>
  <main class="main" style="flex:1;min-width:0;overflow:hidden;display:flex;flex-direction:column">
    <div id="platformTopbar" style="height:46px;flex:none"><button id="platformAssistantBtn">AI</button></div>
    <div id="mainPanels" style="flex:1;min-height:0;overflow:auto;padding:12px">
      <section class="fm-tabpanel active" id="tab_crm" style="height:700px"><header data-app-header style="height:48px">CRM</header><div id="crmBody" style="height:600px">Leads</div></section>
      <section class="fm-tabpanel" id="tab_money" style="height:700px;display:none"><header data-app-header style="height:48px">Money</header><div style="height:600px">Bills</div></section>
    </div>
  </main></div></body></html>`;

test('the full screen assistant has window controls and docks back into the app', async () => {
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
    await page.evaluate(() => {
      window.__APP = { userOrgId: 'org' };
      window.Portal = { capabilities: { current: () => ({}), value: (key, fallback) => key === 'platform.assistant_side' ? 'right' : fallback } };
      const thread = { id: 'main' };
      window.AssistantAPI = { context: async () => ({ main_thread: thread, threads: [thread], agents: [], dashboard: [] }), thread: async () => ({ thread, messages: [{ id: 'u1', role: 'user', content: 'Hello' }, { id: 'a1', role: 'assistant', content: 'Hi there.' }] }) };
      window.openTab = (id) => {
        for (const panel of document.querySelectorAll('.fm-tabpanel')) { const on = panel.id === `tab_${id}`; panel.classList.toggle('active', on); panel.style.display = on ? '' : 'none'; }
        window.dispatchEvent(new CustomEvent('fm:portal-tab:activated', { detail: { id } }));
      };
    });
    for (const file of ['window-manager/window-manager.js', 'doc-markdown/firstmate-markdown.js', 'platform-assistant/platform-assistant.js']) await page.addScriptTag({ url: `/libraries/${file}` });
    const toggle = () => page.evaluate(() => PlatformAssistant.dock.toggle());
    const column = () => page.evaluate(() => PlatformAssistant.dock.column());
    const mode = () => page.evaluate(() => PlatformAssistant.largeMode());
    const box = () => page.locator('.fma-large-dialog').boundingBox();
    const act = (action) => page.locator(`.fma-large [data-window-action=${action}]`).click();
    const pill = page.locator('.fma-docked [data-fma-large-open]');
    const pushed = () => page.evaluate(() => getComputedStyle(document.getElementById('crmBody')).marginRight !== '0px');
    const docked = async () => {
      await page.waitForFunction(() => !!PlatformAssistant.dock.column() && !document.querySelector('.fma-large'));
      assert.equal(await page.locator('main.main > .fma-drawer.fma-docked').count(), 1);
      assert.equal(await page.locator('.fm-window[data-window=docked]').count(), 0, 'never the edge dock');
      assert.equal(await pushed(), true);
    };

    await toggle(); await docked(); await pill.click();
    // Full screen: every control, and the app behind has its room back.
    await page.locator('.fma-large.is-open').waitFor();
    assert.equal(await mode(), 'modal');
    for (const action of ['modal', 'floating', 'place', 'maximize', 'minimize', 'close']) assert.equal(await page.locator(`.fma-large [data-window-action=${action}]`).isVisible(), true, action);
    assert.equal(await page.locator('.fma-large [data-window-action=place]').getAttribute('aria-label'), 'Dock FirstMate Assistant');
    assert.deepEqual(await box(), { x: 16, y: 16, width: 1408, height: 868 });
    assert.equal(await column(), null);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('crmBody')).marginRight === '0px');

    // In the content: the left column and the top bar stay, and can be used.
    await act('maximize');
    assert.deepEqual(await box(), { x: 220, y: 46, width: 1220, height: 854 });
    assert.equal(await page.evaluate(() => document.elementFromPoint(100, 400).id), 'side');
    // Floating: the app behind can be used.
    await act('floating');
    const floating = await box();
    assert.ok(floating.width < 1000 && floating.height < 760, JSON.stringify(floating));
    assert.equal(await page.evaluate(() => document.elementFromPoint(300, 840).closest('.fma-large')), null);
    await page.keyboard.press('Escape');
    assert.equal(await mode(), 'floating');
    // Dragged to the page's edge it stays floating.
    const head = await page.locator('.fma-large-head .fmaf-titles').boundingBox();
    await page.mouse.move(head.x + 20, head.y + 8); await page.mouse.down(); await page.mouse.move(1000, 300, { steps: 4 }); await page.mouse.move(1438, 400, { steps: 4 });
    assert.equal(await page.locator('.fm-window-preview').count(), 0);
    await page.mouse.up();
    assert.equal(await mode(), 'floating');
    // Another app opens under it; nothing closes it.
    await page.evaluate(() => openTab('money')); await page.waitForTimeout(50);
    assert.equal(await mode(), 'floating');
    await page.evaluate(() => openTab('crm')); await page.waitForTimeout(50);
    await act('place'); await docked();

    // Minimized, then opened: docked in its usual place.
    await pill.click(); await act('minimize');
    assert.equal(await mode(), 'minimized');
    assert.equal((await box()).height, 32);
    assert.equal(await page.locator('#platformAssistantBtn').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.fma-large-chat').isVisible(), false);
    await toggle(); await docked();

    // Filling the content, it gives way to the app the person opens, docked beside it.
    await pill.click(); await act('maximize');
    await page.evaluate(() => openTab('money'));
    await page.waitForFunction(() => !document.querySelector('.fma-large') && !!PlatformAssistant.dock.column());
    await page.evaluate(() => openTab('crm')); await docked();

    // Escape docks the full screen form; its X closes the assistant.
    await pill.click(); await page.locator('.fma-large.is-open').waitFor();
    await page.keyboard.press('Escape'); await docked();
    await pill.click(); await act('close');
    assert.deepEqual(await page.evaluate(() => [PlatformAssistant.isOpen(), document.querySelectorAll('.fma-large').length, PlatformAssistant.dock.column()]), [false, 0, null]);
    await toggle(); await docked();
    assert.equal(await page.locator('.fma-docked .fma-msg', { hasText: 'Hi there.' }).count(), 1, 'the same conversation');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
