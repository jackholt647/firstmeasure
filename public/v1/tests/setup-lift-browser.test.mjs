import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Flows phase 2 (docs/architecture/flows.md, "Setups are flows"): a setup module's own pages are lifted into flow steps,
// and their Back and Continue rows move into the setup sheet's footer. The salespeople setup (sales-team-setup.js) is
// two steps: the people page, whose footer primary is Save (the step's Continue saves first and stays on a failure),
// and the done page, whose primary is Done (the setup's finish). Played by the real player and style against the
// library entry in tests/fixtures/sales-team-setup-library.json.
const lib = (file) => readFile(new URL('../../libraries/' + file, import.meta.url), 'utf8');
const LIBS = ['navigation/portal-navigation.js', 'guided-experiences/guided-experiences.js', 'guided-experiences/guided-setup.js'];
const library = JSON.parse(await readFile(new URL('./fixtures/sales-team-setup-library.json', import.meta.url), 'utf8'));
const entry = library.guided_experience.find((experience) => experience.id === 'sales.team.setup');
const resolved = { ...entry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  steps: entry.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };

const STATUS = { you: 'u1', can: { add_people: true, invite: true }, services: [{ id: 'roofing', label: 'Roofing' }, { id: 'gutters', label: 'Gutters' }],
  people: [{ id: 'u1', name: 'Pat Owner', email: 'pat@acme.test', status: 'active' }, { id: 'u2', name: 'Sam Seller', email: 'sam@acme.test', status: 'active' }], salespeople: [], teams: [] };

const PAGE = `<!doctype html><html><head><style>body{margin:0;font:14px Arial;--primary:#1570ef;--primary-rgb:21,112,239}</style></head><body>
  <script>window.__APP={userOrgId:'o',platformApiBase:'https://fm.test/v1/platform'};
    window.calls=[];window.teamStatus=${JSON.stringify(STATUS)};
    window.PlatformAPI={publication:{
      read:async(org,source)=>{window.calls.push({read:source.provider+'.'+source.export});return {status:'ready',value:structuredClone(window.teamStatus)};},
      invoke:async(org,action,target,input)=>{window.calls.push({action,input:structuredClone(input)});
        if(action==='sales.team.setup.apply'){window.teamStatus.salespeople=input.salespeople.map(row=>({...row,name:window.teamStatus.people.find(p=>p.id===row.user_id).name,via:'direct'}));return {value:window.teamStatus};}
        return {value:{}};}}};</script>
  ${LIBS.map((file) => `<script src="/libraries/${file}"></script>`).join('')}
  <script>window.outcome=null;setTimeout(()=>{FirstMateGuides.play('sales.team.setup',{replay:true}).then(result=>{window.outcome=result;});},50);</script></body></html>`;

async function open(browser, viewport){
  const page = await browser.newPage({ viewport }), errors = [], events = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
    if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
    if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (url.pathname.endsWith('/experiences')) return json({ experiences: [resolved], reveals: [], faqs: null });
    if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
    if (url.pathname.endsWith('/complete')) { events.push({ type: 'complete' }); return json({ result: {}, progress: { status: 'completed' } }); }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('https://fm.test/portal/');
  return { page, errors, events };
}
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const footer = (page) => page.evaluate(() => {
  const foot = document.querySelector('.gxs-foot'), shown = (selector) => { const node = foot.querySelector(selector); return !!node && !node.hidden && getComputedStyle(node).display !== 'none'; };
  return { hidden: foot.hidden, back: shown('[data-gxs=back]'), skip: shown('[data-gxs=skip]'), next: foot.querySelector('[data-gxs=next]').textContent.trim(), disabled: foot.querySelector('[data-gxs=next]').disabled };
});

test('the salespeople setup: the people page saves from the footer, the done page finishes from it', async () => {
  const browser = await launch();
  try {
    const { page, errors, events } = await open(browser, { width: 1280, height: 800 });
    await page.waitForSelector('.gxp[data-gxp-page=people] .gxp-item');
    assert.equal(await page.locator('.gxs-step:not(.gxs-above) .gxp-actions').count(), 0, 'the page draws no Back or Save of its own');
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Save salespeople', disabled: false }, 'the sheet footer is the page\'s Back and Save');
    // Nobody ticked: the save says why on the page and the setup stays.
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => /Add at least one salesperson/.test(document.querySelector('[data-gxp-error]')?.textContent || ''));
    assert.equal(await page.locator('.gxp[data-gxp-page=people]').count(), 1);
    assert.equal((await page.evaluate(() => window.calls)).some((call) => call.action), false, 'nothing was saved');
    // Sam ticked, saved: the done step comes up with the footer's Back and Done.
    await page.click('[data-gxp-item=u2] [data-gxp-pick]');
    await page.click('[data-gxs=next]');
    await page.waitForSelector('.gxs-step:not(.gxs-above) .gxp[data-gxp-page=done]');
    const saved = (await page.evaluate(() => window.calls)).filter((call) => call.action);
    assert.deepEqual(saved, [{ action: 'sales.team.setup.apply', input: { salespeople: [{ user_id: 'u2', service_ids: ['roofing', 'gutters'] }] } }]);
    assert.equal((await page.textContent('.gxs-step:not(.gxs-above) .gxs-titlebar h2')).trim(), 'Your salespeople are set up');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1);
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Done', disabled: false });
    assert.equal(await page.locator('.gxs-step .gxp-actions').count(), 0);
    assert.match(await page.textContent('.gxp-rows'), /Sam Seller/);
    // Back walks the steps: the people page again, Sam still ticked (read back from what was saved).
    await page.click('[data-gxs=back]');
    await page.waitForSelector('.gxs-step:not(.gxs-below) .gxp[data-gxp-page=people] [data-gxp-item=u2][data-on=true]');
    await page.click('[data-gxs=next]');
    await page.waitForSelector('.gxs-step:not(.gxs-above) .gxp[data-gxp-page=done]');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1);
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    assert.equal(await page.locator('.gxs').count(), 0, 'the sheet closed');
    assert.deepEqual(events.filter((event) => event.type === 'step_done').map((event) => event.step_id), ['salespeople', 'salespeople', 'salespeople_done']);
    assert.ok(events.some((event) => event.type === 'complete'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the salespeople setup on a phone: the footer is the bottom sheet\'s own, the page has no button row', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await open(browser, { width: 375, height: 812 });
    await page.waitForSelector('.gxp[data-gxp-page=people] .gxp-item');
    // The sheet rises in (gxsRise, .5s) and fits the step: measured once it is still.
    await page.waitForTimeout(1000);
    const layout = await page.evaluate(() => {
      const sheet = document.querySelector('.gxs-sheet').getBoundingClientRect(), foot = document.querySelector('.gxs-foot').getBoundingClientRect();
      return { sheetBottom: Math.round(sheet.bottom), footBottom: Math.round(foot.bottom), width: Math.round(sheet.width), tall: sheet.height >= 812 * 2 / 3 - 1 };
    });
    assert.equal(layout.width, 375);
    assert.equal(layout.sheetBottom, 812, 'a bottom sheet');
    assert.equal(layout.footBottom, 812, 'the footer at its bottom edge');
    assert.equal(layout.tall, true, 'never under two-thirds of the screen');
    assert.equal(await page.locator('.gxs-step .gxp-actions').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
