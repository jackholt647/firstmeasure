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
