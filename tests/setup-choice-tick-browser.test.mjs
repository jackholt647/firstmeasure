// GP-56: a picked choice tile (.gxs-choice, GP-46) shows its check mark in the middle of its round tick. A setup's own
// rule for the spans in its tiles (`.gxw-choice span{display:flex}`) also caught the tick, which lost its centring and
// drew the check in the circle's top-left corner. Runs each setup's own stylesheet, with the shared choice layout, in
// Chromium over the tile's markup, and checks the check mark is centred in the circle. GP-65: "Who does the work" is
// the shared setup step's (setup-steps/company-profile.js) in every setup, with the workforce setup's tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (file) => readFileSync(new URL(`../public/libraries/${file.includes('/') ? file : `guided-experiences/${file}`}`, import.meta.url), 'utf8');
// The shared choice row is the flow `choice` block's tiles (flows phase 2), moved from guided-setup.js.
const SHARED = read('flows/blocks/core.js').match(/\/\* GP-46:[\s\S]*?\*\/([\s\S]*?)`/)[1];

const SETUPS = [
  { file: 'setup-steps/company-profile.js', tile: 'gxc-choice', icon: 'gxc-icon', tick: 'gxc-tick', on: 'aria-checked' },
  { file: 'documents-setup.js', tile: 'gxd-tile', icon: 'gxd-icon', tick: 'gxd-tick', on: 'aria-checked' },
];

for (const setup of SETUPS) {
  test(`${setup.file}: a picked tile's check mark is centred in its tick`, async () => {
    const source = read(setup.file);
    const css = source.match(/const css = `([\s\S]*?)`;/)[1];
    const tick = source.match(/const choiceTick = '([^']+)';/)[1];
    assert.ok(tick.includes(setup.tick), `${setup.file} draws its tick with .${setup.tick}`);
    const tile = (on) => `<button type="button" class="${setup.tile} gxs-choice" ${setup.on}="${on}"><span class="${setup.icon} gxs-choice-icon"><i></i></span><span class="gxs-choice-text"><strong>Crews and subcontractors</strong><small>Some work is ours, some goes to outside companies.</small></span>${tick}</button>`;
    const page = `<!doctype html><html><head><style>*,*::before,*::after{transition:none!important}${SHARED}${css}</style></head>
      <body style="margin:0;font-family:Arial"><div class="gxs-choices" style="--gxs-n:2">${tile(false)}${tile(true)}</div></body></html>`;
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      for (const width of [1200, 400]) {
        const tab = await browser.newPage({ viewport: { width, height: 900 } });
        await tab.setContent(page);
        const ticks = await tab.evaluate((on) => [...document.querySelectorAll('.gxs-choice-tick')].map((el) => {
          const box = el.getBoundingClientRect(), svg = el.querySelector('svg').getBoundingClientRect();
          return { picked: el.parentElement.getAttribute(on) === 'true', opacity: Number(getComputedStyle(el.querySelector('svg')).opacity), dx: (svg.left + svg.width / 2) - (box.left + box.width / 2), dy: (svg.top + svg.height / 2) - (box.top + box.height / 2), svg: svg.width };
        }), setup.on);
        assert.equal(ticks.length, 2);
        for (const mark of ticks) {
          assert.ok(Math.abs(mark.dx) < 1 && Math.abs(mark.dy) < 1, `${setup.file} at ${width}px: check mark is ${mark.dx.toFixed(1)}, ${mark.dy.toFixed(1)} px off the tick's centre`);
          assert.ok(mark.svg >= 10, `${setup.file} at ${width}px: check mark is ${mark.svg}px wide`);
        }
        assert.deepEqual(ticks.map((mark) => mark.opacity), [0, 1], 'only the picked tile shows its check mark');
        await tab.close();
      }
    } finally {
      await browser.close();
    }
  });
}

// GP-220: a choice step's row had 30px over its tiles and 8px under them, so two tiles sat roomy under the title and
// tight on the footer (or the sheet's edge). On a desktop the row's room under the tiles stays close to the room over them.
test('the shared choice row is spaced evenly above and below its tiles on a desktop', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await tab.setContent(`<!doctype html><html><head><style>${SHARED}</style></head><body style="margin:0"><div class="gxs-choices" style="--gxs-n:2"><button class="gxs-choice">a</button><button class="gxs-choice">b</button></div></body></html>`);
    const [top, bottom] = await tab.evaluate(() => { const s = getComputedStyle(document.querySelector('.gxs-choices')); return [parseFloat(s.paddingTop), parseFloat(s.paddingBottom)]; });
    assert.ok(bottom >= 16, `the row has ${bottom}px under its tiles`);
    assert.ok(top - bottom <= 10, `the row has ${top}px over its tiles and ${bottom}px under them`);
  } finally {
    await browser.close();
  }
});
