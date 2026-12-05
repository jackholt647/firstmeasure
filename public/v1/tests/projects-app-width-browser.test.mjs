import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// GP-239: My Projects chooses its phone layout from its own width (container v-app), so a desktop
// page narrowed by a docked window takes the phone layout instead of squashing the desktop one.
const viewer = await readFile(new URL('../../libraries/apps/projects/viewer.js', import.meta.url), 'utf8');
const css = (() => {
  const start = viewer.indexOf('const ViewerCSS = `') + 'const ViewerCSS = `'.length;
  return new Function(`return \`${viewer.slice(start, viewer.indexOf('`;', start))}\`;`)();
})();
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

test('the phone layout, the JS check and the tooltips all follow the app width, not the viewport', () => {
  assert.match(viewer, /\.v-app\{container:v-app \/ inline-size;/);
  assert.match(viewer, /<div class="v-app"><div class="v-wrap">/);
  const phone = viewer.slice(viewer.indexOf('PHONE CONTROL ROW'), viewer.indexOf('MAP, FULL-BLEED'));
  assert.match(phone, /@container v-app \(max-width: 820px\)\{\s*\.v-wrap\{column-gap:8px\}\s*\.v-title\{display:none\}/);
  // Only what belongs to a phone itself (camera, touch drag handles, Manage view's bottom sheet) reads the viewport.
  assert.match(phone, /@media \(max-width: 820px\)\{\s*\.v-stage-card\[draggable="true"\] \.v-stage-drag-handle\{display:none\}/);
  assert.doesNotMatch(viewer, /matchMedia\('\(max-width: 820px\)'\)/);
  assert.match(viewer, /function isPhoneLayout\(\)\{\s*const width = appLayoutWidth\(\);/);
  assert.match(viewer, /if \(isPhoneViewport\(\) && typeof managePanel\.showPopover === 'function'\)/);
  assert.match(viewer, /getComputedStyle\(label\)\.display === 'none'/);
});

test('a wide window with a narrow app gets the phone header; the Map header never overlaps', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.setContent(`<style>${css} body{margin:0} .host{height:600px}</style>
      <div class="host"><div class="v-app"><div class="v-wrap"><div class="v-chrome"><div class="v-head">
        <div class="v-title"><i></i><h1>My Projects</h1></div>
        <div class="v-actions"><div class="v-view-switch">
          <button class="v-btn v-pill" id="vViewStages"><i></i><span class="btn-label">Stages</span></button>
          <button class="v-btn v-pill" id="vViewList"><i></i><span class="btn-label">List</span></button>
          <button class="v-btn v-pill" id="vViewTiles"><i></i><span class="btn-label">Tiles</span></button>
          <button class="v-btn v-pill" id="vViewMap"><i></i><span class="btn-label">Map</span></button>
        </div><div class="v-manage-wrap"><button class="v-btn v-pill" id="vManageView"><i></i><span class="btn-label">Manage view</span></button></div></div>
      </div><div class="v-bar"><div class="v-leftbar"><div class="v-stages-summary visible"><button class="v-board-trigger"><span class="v-board-trigger-label">Roofing</span></button></div></div></div></div>
      <div id="vResults"></div></div></div></div>`);
    const state = (width, map) => page.evaluate(({ width, map }) => {
      document.querySelector('.host').style.width = `${width}px`;
      document.querySelector('.v-wrap').classList.toggle('is-map', map);
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const title = box('.v-title'), picker = box('.v-stages-summary'), actions = box('.v-actions');
      const overlap = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      return {
        title: getComputedStyle(document.querySelector('.v-title')).display,
        label: getComputedStyle(document.querySelector('.v-view-switch .btn-label')).display,
        wrap: getComputedStyle(document.querySelector('.v-wrap')).display,
        overlaps: overlap(title, picker) || overlap(title, actions) || overlap(picker, actions)
      };
    }, { width, map });
    assert.deepEqual(await state(1400, false), { title: 'flex', label: 'block', wrap: 'flex', overlaps: false });
    assert.deepEqual(await state(700, false), { title: 'none', label: 'none', wrap: 'grid', overlaps: false });
    assert.deepEqual(await state(1400, true), { title: 'flex', label: 'block', wrap: 'flex', overlaps: false });
    assert.deepEqual(await state(1050, true), { title: 'none', label: 'block', wrap: 'flex', overlaps: false });
    assert.deepEqual(await state(900, true), { title: 'none', label: 'none', wrap: 'flex', overlaps: false });
    assert.deepEqual(await state(700, true), { title: 'none', label: 'none', wrap: 'block', overlaps: false });
  } finally { await browser.close(); }
});

// GP-495: long board and department names never push Manage view off the desktop Map header: syncHeaderFit turns
// the view buttons and Manage view into icons while the row is too narrow and gives their names back once it fits.
// The department picker (a button since GP-560) is as wide as the department it shows.
test('a desktop Map header too narrow for its names uses icons; Manage view never runs off its edge', async () => {
  const start = viewer.indexOf('  let headerFullWidth = 0;');
  const fit = viewer.slice(start, viewer.indexOf('  // When the view buttons and Manage view are icons', start));
  assert.ok(start > 0 && fit.includes('function syncHeaderFit()'));
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 900 } });
    await page.setContent(`<style>${css} body{margin:0} .host{height:600px}</style>
      <div class="host"><div class="v-app" id="panel"><div class="v-wrap is-map"><div class="v-chrome"><div class="v-head">
        <div class="v-title"><i></i><h1>Projets de toute l\'organisation</h1></div>
        <div class="v-actions"><div class="v-view-switch">
          <button class="v-btn v-pill" id="vViewStages"><i></i><span class="btn-label">Stages</span></button>
          <button class="v-btn v-pill" id="vViewList"><i></i><span class="btn-label">List</span></button>
          <button class="v-btn v-pill" id="vViewTiles"><i></i><span class="btn-label">Tiles</span></button>
          <button class="v-btn v-pill" id="vViewMap"><i></i><span class="btn-label">Map</span></button>
        </div><div class="v-manage-wrap"><button class="v-btn v-pill" id="vManageView" aria-label="Manage view"><i></i><span class="btn-label">Manage view</span></button></div></div>
      </div><div class="v-bar"><div class="v-leftbar"><div class="v-stages-summary visible"><button class="v-board-trigger v-dept-picker" aria-label="Department"><span class="v-board-trigger-label">All available Departments</span><span class="v-board-trigger-icon"></span></button><div class="v-board-menu v-dept-menu" hidden><button class="v-board-option v-dept-option">Sales</button></div><button class="v-board-trigger"><span class="v-board-trigger-label">Confirm material delivery for installation</span><span class="v-board-trigger-icon"></span></button></div></div></div></div>
      <div id="vResults"></div></div></div></div>`);
    await page.evaluate((fit) => {
      window.panelEl = document.querySelector('#panel');
      window.$ = (selector, root) => (root || document).querySelector(selector);
      window.sync = new Function('panelEl', '$', `${fit}
        function syncCompactTooltips(){
          panelEl.querySelectorAll('.v-view-switch .v-btn, #vManageView').forEach((button) => {
            const label = button.querySelector('.btn-label');
            if (getComputedStyle(label).display === 'none') button.setAttribute('data-fm-tooltip', button.getAttribute('aria-label') || '');
            else button.removeAttribute('data-fm-tooltip');
          });
        }
        return syncHeaderFit;`)(window.panelEl, window.$);
    }, fit);
    const state = (width) => page.evaluate((width) => {
      document.querySelector('.host').style.width = `${width}px`;
      window.sync();
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const chrome = box('.v-chrome'), manage = box('#vManageView'), select = document.querySelector('.v-dept-picker');
      return {
        tight: document.querySelector('.v-wrap').classList.contains('v-chrome-tight'),
        label: getComputedStyle(document.querySelector('#vManageView .btn-label')).display,
        inside: manage.right <= chrome.right + 0.5,
        apart: box('.v-title h1').right <= box('.v-stages-summary').left && box('.v-stages-summary').right <= box('.v-actions').left,
        selectFits: select.getBoundingClientRect().width < 230
      };
    }, width);
    assert.deepEqual(await state(1600), { tight: false, label: 'block', inside: true, apart: true, selectFits: true });
    assert.deepEqual(await state(1130), { tight: true, label: 'none', inside: true, apart: true, selectFits: true });
    assert.equal(await page.getAttribute('#vManageView', 'data-fm-tooltip'), 'Manage view');
    assert.deepEqual(await state(1000), { tight: true, label: 'none', inside: true, apart: true, selectFits: true });
    assert.deepEqual(await state(1600), { tight: false, label: 'block', inside: true, apart: true, selectFits: true });
  } finally { await browser.close(); }
});
