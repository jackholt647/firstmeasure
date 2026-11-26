// GP-286: on a phone, a contact list row's initial sits in the middle of its circle (the row's text-column rule used to
// match the avatar span too and push the letter left), and a project chip marks its first line as the project name, so a
// one-letter project title ("Y") does not read as a stray letter above the address. Runs the real contacts app in
// Chromium against a stubbed portal, at the reporter's phone size (433×870).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (file) => readFileSync(new URL(`../public/libraries/${file}`, import.meta.url), 'utf8');

const PORTAL_STUB = `
  window.__route = { tab:'contacts', contactView:'list' };
  window.Portal = {
    cfg:{ orgId:'org_test' }, util:{ hasPerm:() => true }, ui:{ showToast(){} },
    appFlags:{ current:() => ({}), has:() => true, load:async () => {} },
    apps:{ registerPortalApp(app){ window.__contactsApp = app; }, unregisterPortalApp(){} },
    tabs:{ renderTabs(){}, activateTab(){} },
    navigation:{ read:() => ({ ...window.__route }), push(){}, replace(){}, backOrClose(){}, registerHandler(){ return () => {}; }, registerSchema(){} }
  };
  window.PlatformAPI = {
    projects:{ list:async () => ({ documents:[{ id:'project_y', data:{ title:'Y', address:'230 N 2nd St #4, Berthoud, CO 80513, USA', contacts:[{ id:'contact_t' }] } }] }) },
    contacts:{ listAll:async () => [{ id:'contact_t', name:'Test Boy', email:'test@test.com', phone:'(123) 456-7890' }], settings:async () => ({ settings:{ tags:[] } }) }
  };`;

test('phone list row: centred initial and a project chip that names the project', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // A real origin: the app reads localStorage, which about:blank refuses.
    await page.route('https://contacts.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body style="margin:0"><main class="main"><div id="mainPanels"><div id="contactsRoot"></div></div></main></body></html>' }));
    await page.goto('https://contacts.test/portal/');
    await page.addScriptTag({ content: PORTAL_STUB });
    await page.addScriptTag({ content: read('apps/contacts/app.js') });
    await page.waitForFunction(() => window.__contactsApp, null, { timeout: 5000 });
    await page.evaluate(() => window.__contactsApp.mount(document.getElementById('contactsRoot')));
    await page.waitForSelector('.ct-table-row .ct-chip');
    const row = await page.evaluate(() => {
      const avatar = document.querySelector('.ct-table-row .ct-avatar'), box = avatar.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(avatar);
      const letter = range.getBoundingClientRect();
      const chip = document.querySelector('.ct-table-row .ct-chip');
      return {
        letter: avatar.textContent.trim(), offset: Math.abs((letter.left + letter.width / 2) - (box.left + box.width / 2)),
        chipTitle: chip.querySelector('span').textContent.trim(), chipIcon: chip.querySelector('span i')?.className || ''
      };
    });
    assert.equal(row.letter, 'T');
    assert.ok(row.offset < 2, `the initial is centred in its circle (off by ${row.offset}px)`);
    assert.equal(row.chipTitle, 'Y');
    assert.match(row.chipIcon, /fa-folder/, 'the chip title is marked as a project');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
