// GP-206: measurements entered by hand in the project details tray fill the space left in the tray, lay out every
// field (More measurements included) and scroll with the tray; the start (order or enter by hand) stays as tall as its
// content. GP-216: the rows are dense (name and value on one line at the tray's width), opening More measurements brings
// the first measurement to the top of the tray's column instead of leaving it at the end, and only the rows it adds
// come in. Renders project-request/app.js's own tray CSS around the real manual-measurements.js editor in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/project-request/app.js', import.meta.url), 'utf8');
const editor = readFileSync(new URL('../public/libraries/apps/materials/manual-measurements.js', import.meta.url), 'utf8');

// The tray's measurement rules, as app.js injects them (a template literal, so its backslashes are doubled).
function trayCss(){
  const start = app.indexOf('    .r-tray-measurements{margin');
  const end = app.indexOf('    /* The order status card', start);
  assert.ok(start > 0 && end > start, 'tray measurement CSS found in project-request/app.js');
  return app.slice(start, end).replace(/\\\\/g, '\\');
}

// The Measurements view as scope-of-work.js builds it in the tray (measurementsOnly), with the start showing.
const FIELDS = Array.from({ length: 30 }, (_, i) => ({ key: `m${i}`, label: `Measurement ${i}`, unit: 'ft', group: i < 2 ? 'area' : 'length', required: i === 0 }));

async function tray(page){
  await page.setContent(`<!doctype html><html><head><style>body{margin:0;font-family:sans-serif}
    .r-scroll{width:380px;height:700px;overflow:auto}
    ${trayCss()}</style></head><body><div id="rOverlay"><div class="r-details-tray"><div class="r-scroll">
      <div style="height:200px">Contact and address</div>
      <section id="rTrayMeasurements" class="r-tray-measurements"><header><span>Measurements</span></header>
        <div class="r-tray-measure-root" data-tray-measure-root><div class="sw-viewport">
          <div class="sw-panel" data-scope-panel="roof" hidden></div>
          <div class="sw-panel sw-manual" data-scope-manual hidden></div>
          <div class="sw-panel" data-scope-measurement-start><div class="sw-doc-empty sw-measurement-start"><strong>Get measurements</strong><button>Add measurements manually</button></div></div>
        </div></div>
      </section>
      <div style="height:40px">Below</div>
    </div></div></div></body></html>`);
  await page.evaluate(async source => { window.editor = await import(`data:text/javascript;base64,${btoa(unescape(encodeURIComponent(source)))}`); }, editor);
}
const box = (page, selector) => page.evaluate(selector => { const node = document.querySelector(selector), rect = node.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, height: rect.height, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, scrollTop: node.scrollTop }; }, selector);

test('the tray editor fills the tray, lays out every field and scrolls with the tray (GP-206, GP-216)', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 760 } }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await tray(page);
    // The start is as tall as its content, not stretched to the bottom of the tray.
    const start = await box(page, '.r-tray-measure-root');
    assert.ok(start.height < 300, `start is ${start.height}px tall`);

    // Add measurements manually: scope-of-work.js hides the start and shows the editor (nothing on the section changes).
    await page.evaluate(fields => {
      document.querySelector('[data-scope-measurement-start]').hidden = true;
      const panel = document.querySelector('[data-scope-manual]'); panel.hidden = false;
      window.editor.mount(panel, { orgId: 'org', projectId: 'project', mode: 'edit', form: { fields, schemas: [{ title: 'Roofing' }], manual: { values: {} } } });
    }, FIELDS);
    const scroller = await box(page, '.r-scroll'), filled = await box(page, '.r-tray-measure-root');
    assert.ok(filled.height > 400, `the editor fills the space left in the tray (${filled.height}px)`);
    assert.ok(filled.bottom <= scroller.bottom && scroller.bottom - filled.bottom < 80, 'the editor reaches the foot of the tray');
    // Dense: at the tray's width each field's name and value share one line, and the section does not repeat its heading.
    const rows = await page.evaluate(() => [...document.querySelectorAll('.smm-row')].map(row => { const label = row.querySelector('.smm-label').getBoundingClientRect(), field = row.querySelector('.smm-field').getBoundingClientRect(); return { height: row.getBoundingClientRect().height, inline: field.left >= label.right - 1 && Math.abs((field.top + field.bottom) / 2 - (label.top + label.bottom) / 2) < 8 }; }));
    assert.ok(rows.every(row => row.inline), 'name and value share a line');
    assert.ok(rows.every(row => row.height <= 40), `rows are dense (${rows.map(row => row.height).join(', ')}px)`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.r-tray-measurements>header')).display), 'none', 'the section label is not repeated above the editor heading');
    await page.waitForTimeout(400);

    // More measurements: every field is laid out in the tray's column, the first measurement comes to the top of the
    // column (not its end), only the added rows come in, and the tray scrolls to the last one.
    await page.locator('[data-smm-more]').click();
    const animated = await page.evaluate(() => ({ kept: document.querySelector('[data-smm-row="m0"]').classList.contains('smm-new'), added: document.querySelector('[data-smm-row="m2"]').classList.contains('smm-new') }));
    assert.deepEqual(animated, { kept: false, added: true }, 'rows already on screen stay still; added rows come in');
    await page.waitForFunction(() => { const s = document.querySelector('.r-scroll'), g = document.querySelector('.smm-group'); return Math.abs(g.getBoundingClientRect().top - s.getBoundingClientRect().top - 8) < 2; }, null, { timeout: 2000 });
    const panel = await box(page, '[data-scope-manual]'), root = await box(page, '.r-tray-measure-root'), grown = await box(page, '.r-scroll');
    assert.equal(panel.scrollHeight, panel.clientHeight, 'the editor is not clipped inside its panel');
    assert.ok(root.height >= panel.height, 'the measurements box grows with the editor');
    assert.ok(grown.scrollTop > 200 && grown.scrollTop < grown.scrollHeight - grown.clientHeight - 200, `the first measurement is at the top, not the end (${grown.scrollTop})`);
    assert.ok(grown.scrollHeight > grown.clientHeight + 500, 'the tray scrolls');
    await page.locator('[data-smm-key="m29"]').scrollIntoViewIfNeeded();
    const last = await box(page, '[data-smm-row="m29"]'), after = await box(page, '.r-scroll');
    assert.ok(last.top >= after.top && last.bottom <= after.bottom, 'the last field can be reached');
    assert.equal((await box(page, '[data-scope-manual]')).scrollTop, 0, 'the tray scrolls, not a box inside it');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
