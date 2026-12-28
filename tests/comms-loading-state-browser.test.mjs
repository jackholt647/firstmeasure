// GP-8: Communications never paints unstyled while its stylesheets load. The project window draws the Comms tab's
// panelHtml before it is mounted, so that shell is hidden until the inbox's styles (kit.css) are here, and the app runtime
// shows one loading state meanwhile, for the tab and for Communications alike. Whatever the call screens draw with
// communications.css waits behind CommunicationsUI.whenStyled. The stylesheet's request is held back here.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, loaded, openPage } from './helpers/comms-kit-page.mjs';

let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

/** Whether a person can see it: drawn, not hidden and not see-through. */
const seen = (page, selector) => page.evaluate((selector) => { const el = document.querySelector(selector); return !!el && el.getBoundingClientRect().height > 0 && el.checkVisibility({ visibilityProperty:true, opacityProperty:true }); }, selector);

for (const [what, id, files, surface] of [
  ['a project\'s Comms tab', 'project.comms', ['apps/comms/project.js'], 'project_modal'],
  ['Communications', 'portal.chat', ['apps/comms/workspace.js', 'apps/chat/app.js'], 'portal_tab']
]) test(`${what} is loading, never unstyled, until its styles are here`, async () => {
  const { page, errors, release, close } = await openPage(browser, { viewport:{ width:433, height:870 }, route:{ tab:'chat' }, held:['kit.css'], files });
  try {
    await page.waitForFunction((id) => window.FirstMateEmbeddableApps.getApp(id)?.mount, id);
    if (id === 'project.comms') {
      // What the project window paints before it mounts the tab.
      await page.evaluate((id) => { document.getElementById('root').innerHTML = window.FirstMateEmbeddableApps.getApp(id).panelHtml({}); }, id);
      assert.equal(await seen(page, '#root h2'), false, 'the shell painted before mount is hidden');
    }
    await page.evaluate(([id, surface]) => { void window.FirstMateEmbeddableApps.mount(document.getElementById('root'), id, { surface, orgId:'org_1', project:{ id:'project_1' }, projectId:'project_1', active:true }); }, [id, surface]);
    await page.waitForFunction(() => document.querySelector('.fm-styles-wait') && !document.querySelector('.fm-styles-wait').getAnimations().length);
    assert.equal(await seen(page, '.fm-styles-wait'), true, 'loading');
    assert.equal(await page.locator('#root').getAttribute('aria-busy'), 'true');
    assert.equal(await seen(page, '#root :is(h1,h2)'), false, 'nothing of the app shows without its styles');
    release('kit.css');
    await loaded(page);
    await page.waitForFunction(() => !document.querySelector('.fm-styles-wait'));
    await page.waitForFunction(() => document.querySelector('#root :is(h1,h2)').checkVisibility({ visibilityProperty:true }) && document.querySelector('.ck').checkVisibility({ visibilityProperty:true }));
    assert.equal(await page.locator('#root').getAttribute('aria-busy'), null);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('what is drawn with communications.css is a loading state until that has loaded', async () => {
  const { page, release, close } = await openPage(browser, { held:['communications.css'] });
  try {
    await page.evaluate(() => { document.getElementById('root').innerHTML = '<section class="fmcm">Calls</section>'; Portal.CommunicationsUI.whenStyled(document.querySelector('.fmcm')); });
    assert.equal(await seen(page, '.fmcm'), false);
    const waiting = page.getByRole('status').filter({ hasText:'Loading' });
    assert.equal(await waiting.isVisible(), true);
    assert.equal(await waiting.evaluate((el) => getComputedStyle(el).justifyContent), 'center', 'styled without the stylesheet');
    release('communications.css');
    await waiting.waitFor({ state:'detached' });
    assert.equal(await seen(page, '.fmcm'), true);
  } finally { await close(); }
});
