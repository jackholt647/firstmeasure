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

// The equipment setup (equipment-setup.js) lifted: locations, kinds, units and done are four steps; Continue checks
// each page and stays with the reason; the units step's primary applies (a failure stays); the done step has no Back
// and Done finishes. What was chosen carries from step to step.
const equipmentLibrary = JSON.parse(await readFile(new URL('./fixtures/equipment-setup-library.json', import.meta.url), 'utf8'));
const equipmentEntry = equipmentLibrary.guided_experience.find((experience) => experience.id === 'equipment.setup');
const equipmentResolved = { ...equipmentEntry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  steps: equipmentEntry.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
const EQUIPMENT_PAGE = PAGE.replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('equipment.setup'")
  .replace('window.PlatformAPI={publication:{', `window.failApply=false;window.PlatformAPI={publication:{
      read:async(org,source)=>source.provider==='company-profile'?{status:'ready',value:{industry:'roofing',company_type:'roofing_contractor',locations:2}}:{status:'ready',value:{facilities:[],equipment:[]}},
      invoke:async(org,action,target,input)=>{window.calls.push({action,input:structuredClone(input)});if(window.failApply)throw new Error('Equipment could not be saved.');
        const yards=input.facilities.map((row,at)=>({id:'yard_'+(at+1),name:row.name}));
        return {value:{facilities:yards,equipment:input.equipment.map(row=>({key:row.key,name:row.name,units:Object.fromEntries(Object.entries(row.units).map(([key,n])=>[yards[input.facilities.findIndex(f=>f.key===key)].id,n]))}))}};}},
      _unused:{`);

test('the equipment setup: four steps, the footer checks each page, applies on the units step and finishes on the done step', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], events = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: EQUIPMENT_PAGE });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [equipmentResolved], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
      if (url.pathname.endsWith('/complete')) { events.push({ type: 'complete' }); return json({ result: {}, progress: { status: 'completed' } }); }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    const on = (name) => page.waitForSelector(`.gxs-step:not(.gxs-above):not(.gxs-below) [data-gxe-page=${name}]`);
    const settled = () => page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1);
    await on('locations'); await settled();
    assert.equal(await page.locator('.gxs-step .gxe-actions').count(), 0, 'no button row of its own');
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Continue', disabled: false });
    await page.locator('[data-gxe-loc-name]').nth(1).fill('');
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => /name/.test(document.querySelector('[data-gxe-error]')?.textContent || ''));
    assert.equal(await page.locator('[data-gxe-page=locations]').count(), 1, 'a location with no name stays');
    await page.locator('[data-gxe-loc-name]').nth(1).fill('North yard');
    await page.click('[data-gxs=next]');
    await on('equipment'); await settled();
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Continue', disabled: false });
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => /at least one/.test(document.querySelector('[data-gxe-error]')?.textContent || ''));
    await page.click('[data-gxe-kind=dump_truck]');
    // Back and on again keeps what was chosen on both pages.
    await page.click('[data-gxs=back]');
    await on('locations'); await settled();
    assert.deepEqual(await page.locator('[data-gxe-loc-name]').evaluateAll((nodes) => nodes.map((node) => node.value)), ['Main shop', 'North yard']);
    await page.click('[data-gxs=next]');
    await on('equipment'); await settled();
    assert.equal(await page.getAttribute('[data-gxe-kind=dump_truck]', 'aria-pressed'), 'true');
    await page.click('[data-gxs=next]');
    await on('units'); await settled();
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Set up my equipment', disabled: false });
    await page.locator('[data-gxe-unit-row=dump_truck] [data-gxe-count]').nth(0).locator('[data-gxe-plus]').click();
    await page.evaluate(() => { window.failApply = true; });
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => /could not be saved/.test(document.querySelector('[data-gxe-error]')?.textContent || ''));
    assert.equal(await page.locator('[data-gxe-page=units]').count(), 1, 'a failed apply stays on the page with the reason');
    await page.evaluate(() => { window.failApply = false; });
    await page.click('[data-gxs=next]');
    await on('done'); await settled();
    const sent = (await page.evaluate(() => window.calls)).filter((call) => call.action === 'equipment.setup.apply').at(-1);
    assert.deepEqual(sent.input.facilities, [{ key: 'loc1', name: 'Main shop' }, { key: 'loc2', name: 'North yard' }]);
    assert.deepEqual(sent.input.equipment.map((row) => [row.key, row.units]), [['dump_truck', { loc1: 2, loc2: 0 }]]);
    assert.match(await page.textContent('[data-gxe-done=dump_truck]'), /2 in your fleet/);
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Done', disabled: false }, 'nothing to go back to once it is written');
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// A lifted page whose data did not load cannot go on (verified on dev 2026-11-27: the team setup opened without the
// appointment that names its department): the footer's primary is off and its wrapper says why.
test('a lifted page that could not load keeps its footer primary off, with the reason', async () => {
  const browser = await launch();
  try {
    const team = library.guided_experience.find((experience) => experience.id === 'team.setup');
    const resolvedTeam = { ...team, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
      steps: team.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: PAGE.replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('team.setup'") });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [resolvedTeam], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) return json({ recorded: true });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    await page.waitForFunction(() => /Open this from an appointment/.test(document.querySelector('[data-gxp-error]')?.textContent || ''));
    await page.waitForFunction(() => document.querySelector('[data-gxs=next]')?.disabled === true);
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Save', disabled: true });
    assert.match(await page.getAttribute('.gxs-next-wrap', 'title'), /Open this from an appointment/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The workforce setup (workforce-setup.js) lifted: who, count, work, pay, invite, see and done are steps. "Who does the
// work" answered is passed going on and reached going back; the invite page's "Not now" is the footer's Skip, which
// saves and passes "what they see"; Back from done changes what was saved; Yes, then what they see, saves and invites.
const workforceLibrary = JSON.parse(await readFile(new URL('./fixtures/workforce-setup-library.json', import.meta.url), 'utf8'));
const workforceEntry = workforceLibrary.guided_experience.find((experience) => experience.id === 'operations.workforce.setup');
const workforceResolved = { ...workforceEntry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  steps: workforceEntry.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
const WORKFORCE_STUBS = `window.PlatformAPI={publication:{
      read:async(org,source)=>{const copy=(id,text)=>({id,label:{key:'gx_workforce_'+id,text},hint:{key:'gx_workforce_'+id+'_hint',text}});
        const workforces=[copy('just_me','Just me'),copy('crews','Our own crews'),copy('subcontractors','Subcontractors'),copy('crews_and_subs','Crews and subcontractors')];
        const people=[{id:'me',name:'Mia Owner',email:'mia@example.com',status:'active'},{id:'ben',name:'Ben Hart',email:'ben@example.com',status:'invited'}];
        const profile={workforce:'crews',services:[{id:'roof_replacement',label:'Roof replacement'}],work_kinds:['roofing']};
        const value=source.provider==='workforce-setup'?{profile,workforces,assignees:[],people,can:{add_people:true,invite:true}}:source.export==='catalog'?{workforces,services:[{id:'roof_replacement',label:{key:'gx_s',text:'Roof replacement'}}]}:{workforce:'crews',answered:{workforce:true}};
        return {status:'ready',value};},
      invoke:async(org,action,target,input)=>{window.calls.push({action,input:structuredClone(input)});
        if(action==='operations.workforce.setup.apply')return {value:{assignees:input.labor.assignees.map((row,at)=>({kind:row.kind,name:row.name,ref:row.ref||{type:row.kind,id:'saved_'+at}}))}};
        if(action==='workforce.users.invite')return {value:{sent:input.user_ids.length,invites:input.user_ids.map(user_id=>({user_id,ok:true}))}};
        return {value:{}};}},
      _unused:{`;
const WORKFORCE_PAGE = PAGE.replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('operations.workforce.setup'")
  .replace("window.__APP={userOrgId:'o',", "window.__APP={userOrgId:'o',userId:'me',userName:'Mia Owner',")
  .replace('window.PlatformAPI={publication:{', WORKFORCE_STUBS);

async function workforcePage(browser, viewport){
  const page = await browser.newPage({ viewport }), errors = [], events = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
    if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
    if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: WORKFORCE_PAGE });
    if (url.pathname.endsWith('/experiences')) return json({ experiences: [workforceResolved], reveals: [], faqs: null });
    if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
    if (url.pathname.endsWith('/complete')) { events.push({ type: 'complete' }); return json({ result: {}, progress: { status: 'completed' } }); }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('https://fm.test/portal/');
  const on = async (name) => { await page.waitForSelector(`.gxs-step:not(.gxs-above):not(.gxs-below) [data-gxw-page=${name}]`); await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1); };
  return { page, errors, events, on };
}

test('the workforce setup: pages are steps, a page with nothing to ask is passed, Not now is the footer Skip', async () => {
  const browser = await launch();
  try {
    const { page, errors, events, on } = await workforcePage(browser, { width: 1280, height: 800 });
    // Answered: the setup opens on how many; the question is passed, never viewed.
    await on('count');
    assert.equal(await page.locator('.gxs-step .gxw-actions').count(), 0, 'no button row of its own');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Continue', disabled: false });
    assert.deepEqual(events.filter((event) => event.type === 'step_view').map((event) => event.step_id), ['workforce_count']);
    // Back reaches the question, to change the answer.
    await page.click('[data-gxs=back]');
    await on('who');
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Continue', disabled: false });
    await page.click('[data-gxs=next]');
    await on('count');
    await page.click('[data-gxs=next]');
    await on('work');
    await page.locator('.gxw-card').first().locator('[data-gxw-pick]').click();
    await page.locator('.gxw-card').first().locator('[data-gxw-member="ben"]').click();
    await page.click('[data-gxs=next]');
    await on('pay');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Continue', disabled: false });
    await page.click('[data-gxs=next]');
    await on('invite');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: true, next: 'Yes, invite them', disabled: false });
    assert.equal((await page.textContent('.gxs-foot [data-gxs=skip]')).trim(), 'Not now');
    // Not now: saved, nobody invited, what they see is passed, the summary shows.
    await page.click('[data-gxs=skip]');
    await on('done');
    assert.deepEqual((await page.evaluate(() => window.calls)).map((call) => call.action), ['operations.workforce.setup.apply']);
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Done', disabled: false });
    // Back from done changes what was saved: the invite again (what they see is passed going back too).
    await page.click('[data-gxs=back]');
    await on('invite');
    await page.click('[data-gxs=next]');
    await on('see');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Save and send invites', disabled: false });
    await page.click('[data-gxs=next]');
    await on('done');
    assert.deepEqual((await page.evaluate(() => window.calls)).map((call) => call.action), ['operations.workforce.setup.apply', 'operations.workforce.setup.apply', 'workforce.users.invite']);
    assert.match(await page.textContent('.gxw-done'), /1 invite/);
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    const viewed = events.filter((event) => event.type === 'step_view').map((event) => event.step_id);
    assert.equal(viewed.filter((id) => id === 'workforce_see').length, 1, 'what they see is viewed once, after Yes');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// "Just me" answered: nothing to count; the setup opens on naming the work, as the one-step setup did (verified on dev
// 2026-11-27: before this, the lifted setup asked how many).
test('the workforce setup for "just me" opens on the work: who and how many are passed', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], events = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: WORKFORCE_PAGE.split("workforce:'crews'").join("workforce:'just_me'") });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [workforceResolved], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    await page.waitForSelector('.gxs-step [data-gxw-page=work]');
    assert.deepEqual(events.filter((event) => event.type === 'step_view').map((event) => event.step_id), ['workforce_work']);
    // Back goes to the question (how many is passed going back too).
    await page.click('[data-gxs=back]');
    await page.waitForSelector('.gxs-step:not(.gxs-above):not(.gxs-below) [data-gxw-page=who]');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The appointment setup (appointments-setup.js) lifted: the per-kind page is one step repeated per chosen kind (`each`
// over appointment-setup.status kinds), the business phone offer is passed unless a text is wanted (its "Skip for now"
// is the footer's Skip), and the finish books an appointment from the footer. Events name each copy's kind.
const appointmentLibrary = JSON.parse(await readFile(new URL('./fixtures/appointment-setup-library.json', import.meta.url), 'utf8'));
const appointmentEntry = appointmentLibrary.guided_experience.find((experience) => experience.id === 'appointments.setup');
const appointmentResolved = { ...appointmentEntry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  steps: appointmentEntry.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
const APPOINTMENT_STUBS = `window.PlatformAPI={publication:{
      read:async(org,source)=>{window.calls.push({read:source.provider+'.'+source.export});
        const t=(key,text)=>({key,text});
        const status={kinds:[{id:'sales',category:'sales',reminder:false,on_my_way:false,attendees:['me'],offered:['me','sales_team']},{id:'delivery',category:'production',reminder:false,on_my_way:false,attendees:[],offered:['crews']}],no_sales:false,workforce:'crews'};
        const catalog={kinds:[{id:'sales',label:t('gx_k_sales','Sales appointment'),offer:['me','sales_team']},{id:'delivery',label:t('gx_k_delivery','Material delivery'),offer:['crews']}],
          attendees:[{id:'me',label:t('gx_a_me','Me')},{id:'sales_team',label:t('gx_a_sales','A salesperson')},{id:'crews',label:t('gx_a_crews','Crews')}],categories:[{id:'sales',label:t('gx_c_sales','Sales')},{id:'production',label:t('gx_c_prod','Production')}]};
        return {status:'ready',value:source.export==='catalog'?catalog:status};},
      invoke:async(org,action,target,input)=>{window.calls.push({action,input:structuredClone(input)});return {value:{}};}},
      _unused:{`;
const APPOINTMENT_PAGE = PAGE.replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('appointments.setup'").replace('window.PlatformAPI={publication:{', APPOINTMENT_STUBS);

async function appointmentPage(browser, viewport){
  const page = await browser.newPage({ viewport }), errors = [], events = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
    if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
    if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: APPOINTMENT_PAGE });
    if (url.pathname.endsWith('/experiences')) return json({ experiences: [appointmentResolved], reveals: [], faqs: null });
    if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
    if (url.pathname.endsWith('/complete')) { events.push({ type: 'complete', body: JSON.parse(route.request().postData() || '{}') }); return json({ result: {}, progress: { status: 'completed' } }); }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('https://fm.test/portal/');
  const onKind = async (id) => { await page.waitForSelector(`.gxs-step:not(.gxs-above):not(.gxs-below) [data-gxa-kind=${id}]`); await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1); };
  const on = async (title) => { await page.waitForFunction((title) => { const s = document.querySelectorAll('.gxs-step'); return s.length === 1 && s[0].querySelector('.gxs-titlebar h2')?.textContent.includes(title); }, title); await page.waitForTimeout(150); };
  return { page, errors, events, onKind, on };
}

test('the appointment setup: one step per kind, the phone offer only when a text is wanted, the finish from the footer', async () => {
  const browser = await launch();
  try {
    const { page, errors, events, onKind, on } = await appointmentPage(browser, { width: 1280, height: 800 });
    await onKind('sales');
    assert.equal(await page.locator('.gxs-step .gxa-actions').count(), 0, 'no button row of its own');
    assert.deepEqual(await footer(page), { hidden: false, back: false, skip: false, next: 'Continue', disabled: false });
    assert.equal((await page.textContent('.gxs-step .gxs-titlebar h2')).trim(), 'Sales appointment');
    await page.click('[data-gxs=next]');
    await onKind('delivery');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Continue', disabled: false });
    // A text for deliveries: the business phone is offered next.
    await page.click('[data-gxa-toggle=reminder]');
    await page.click('[data-gxs=next]');
    await on('business phone');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: true, next: 'Set up phone', disabled: false });
    assert.equal((await page.textContent('.gxs-foot [data-gxs=skip]')).trim(), 'Skip for now');
    await page.click('[data-gxs=skip]');
    await on('appointment types are ready');
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: false, next: 'Book an appointment', disabled: false });
    // Back walks the copies: the offer, then deliveries with the reminder still on; turned off, the offer is passed.
    await page.click('[data-gxs=back]');
    await on('business phone');
    await page.click('[data-gxs=back]');
    await onKind('delivery');
    assert.equal(await page.getAttribute('[data-gxa-toggle=reminder]', 'aria-checked'), 'true');
    await page.click('[data-gxa-toggle=reminder]');
    await page.click('[data-gxs=next]');
    await on('appointment types are ready');
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    const done = events.find((event) => event.type === 'complete');
    assert.deepEqual(done.body.selections.appointment_types.map((type) => [type.id, type.reminder]), [['sales', false], ['delivery', false]]);
    // Each copy's events say which kind it was; the step is the definition's own.
    const views = events.filter((event) => event.type === 'step_view' && event.step_id === 'types').map((event) => event.properties?.item);
    assert.deepEqual(views, ['sales', 'delivery', 'delivery']);
    assert.deepEqual((await page.evaluate(() => window.calls)).filter((call) => call.read === 'appointment-setup.status').length >= 1, true, 'the copies come from the published status');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the appointment setup on a phone: the per-kind step is a bottom sheet with the footer at its edge', async () => {
  const browser = await launch();
  try {
    const { page, errors, onKind } = await appointmentPage(browser, { width: 375, height: 812 });
    await onKind('sales');
    await page.waitForTimeout(1000);
    const layout = await page.evaluate(() => ({ bottom: Math.round(document.querySelector('.gxs-sheet').getBoundingClientRect().bottom), foot: Math.round(document.querySelector('.gxs-foot').getBoundingClientRect().bottom) }));
    assert.deepEqual(layout, { bottom: 812, foot: 812 });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// A step condition (`when`, the one condition contract) is decided on the server with branches: moving on waits for the
// server's next step, and a step whose condition does not hold is never shown.
test('a step whose condition does not hold is passed: the run asks the server where to go', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], events = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const t = (key, text) => ({ key, text });
    const definition = { id: 'test.when', version: 1, kind: 'modal', scope: 'organization', title: t('gx_tw', 'When'), tab: '', replayable: true, triggers: [], variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
      steps: [{ id: 'a', widget: 'test-pick', title: t('gx_a', 'A'), options: {}, say: [], selects: ['picked'], required: true, next: null },
        { id: 'b', widget: 'test-pick', title: t('gx_b', 'B'), options: {}, say: [], selects: [], required: true, next: null, when: { field: 'selections.picked', operator: 'equals', value: 'yes' } },
        { id: 'c', widget: 'test-pick', title: t('gx_c', 'C'), options: {}, say: [], selects: [], required: true, next: null }],
      completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
    const html = PAGE.replace("setTimeout(()=>{FirstMateGuides.play('sales.team.setup'", "FirstMateGuidedSetup.registerWidget('test-pick',{render(el,ctx){el.innerHTML='<p class=\"seen\">'+ctx.step.id+'</p>';ctx.change({picked:'no'});return {valid:()=>true};}});setTimeout(()=>{FirstMateGuides.play('test.when'");
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [definition], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) {
        const body = JSON.parse(route.request().postData() || '{}'); events.push(body);
        // As the server (service.ts nextStep): b only when picked is yes.
        return json({ recorded: true, ...(body.type === 'step_done' && body.step_id === 'a' ? { next_step: body.selections?.picked === 'yes' ? 'b' : 'c' } : {}) });
      }
      if (url.pathname.endsWith('/complete')) return json({ result: {}, progress: { status: 'completed' } });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    await page.waitForSelector('.gxs-step .seen');
    assert.equal(await page.textContent('.gxs-step .seen'), 'a');
    await page.click('[data-gxs=next]');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1 && document.querySelector('.gxs-step .seen')?.textContent === 'c');
    assert.deepEqual(events.filter((event) => event.type === 'step_view').map((event) => event.step_id), ['a', 'c'], 'b is never viewed');
    await page.click('[data-gxs=back]');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1 && document.querySelector('.gxs-step .seen')?.textContent === 'a');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The Communications setup (comms-setup.js) played as the widget `comms-hub` ("Host footer"): its pages are choices, so
// it stays one step, and each page's buttons are drawn in the sheet's footer: the business phone's explanation (Back,
// Register for texting), the registration workflow (given the footer), the done page's finish.
const commsLibrary = JSON.parse(await readFile(new URL('./fixtures/comms-setup-library.json', import.meta.url), 'utf8'));
const commsEntry = commsLibrary.guided_experience.find((experience) => experience.id === 'comms.setup');
const commsResolved = { ...commsEntry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  steps: commsEntry.steps.map((step) => ({ ...step, next: null })), completion: { action: null, screen: 'none', say: [], then: [] }, progress: null };
const COMMS_STUBS = `window.registration='none';window.PlatformAPI={baseUrl:()=>'/v1/platform',
      request:async()=>({can_manage:true,payment_details:{has_payment_method:true},subscriptions:[],prices:[]}),
      publication:{invoke:async(org,action,target,input)=>{window.calls.push({action,input:structuredClone(input||{})});
        const s=window.commsStatus||(window.commsStatus={phone:{texts:false,calls:false,numbers:[],texting_numbers:[],registration:'none'},email:{on:false,address:''},done:{phone:false,email:false}});
        if(action==='comms.setup.start'&&input.channel==='phone'){s.phone={texts:true,calls:registration==='approved',numbers:registration==='approved'?['+12025550100']:[],texting_numbers:[],registration};s.done.phone=true;}
        return {value:structuredClone(s)};},
      read:async()=>({status:'ready',value:{}})},
      _unused:{`;
const COMMS_SCRIPTS = `<script>window.FirstMatePlatformBilling={isEnabled:()=>false};window.FirstMateSetupWizard={open(){}};
    window.FirstMateSmsRegistration={open:options=>new Promise(resolve=>{window.calls.push({action:'registration.open',footer:options.footer===document.querySelector('.gxs-foot [data-gxs-own]')});
      options.footer.innerHTML='<button type="button" data-fm-back>Back</button><button type="button" class="primary" data-fm-next>Continue</button>';
      window.submitRegistration=()=>{registration='approved';resolve({id:'profile'});};})};
    window.DomainsAPI={config:async()=>({configured:false})};window.FirstMateDomainsSettings={openForEmail:async()=>{}};
    window.outcome=null;`;
const COMMS_PAGE = PAGE.replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('comms.setup'").replace('window.PlatformAPI={publication:{', COMMS_STUBS)
  .replace('<script>window.outcome=null;', COMMS_SCRIPTS);

const own = (page) => page.evaluate(() => {
  const foot = document.querySelector('.gxs-foot'), slot = foot.querySelector('[data-gxs-own]');
  return { own: foot.hasAttribute('data-own'), buttons: slot ? [...slot.querySelectorAll('button')].map((button) => button.textContent.trim()) : [], rows: document.querySelectorAll('.gxs-step .gxc-actions, .gxs-step .gxt-actions').length };
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) test(`the Communications setup at ${viewport.width}: one step, every page's buttons in the sheet's footer`, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport }), errors = [], events = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: COMMS_PAGE });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [commsResolved], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) { events.push(JSON.parse(route.request().postData() || '{}')); return json({ recorded: true }); }
      if (url.pathname.endsWith('/complete')) { events.push({ type: 'complete' }); return json({ result: {}, progress: { status: 'completed' } }); }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    await page.waitForSelector('.gxs-step [data-gxc-start="phone"]');
    // The start: two choices and no row; the footer is the step's own, hidden while empty.
    assert.deepEqual(await own(page), { own: true, buttons: [], rows: 0 });
    assert.equal(await page.evaluate(() => document.querySelector('.gxs-foot').hidden), true);
    // The business phone's explanation: Back and Register in the footer, none in the page.
    await page.click('[data-gxc-start="phone"]');
    await page.waitForSelector('.gxs-step [data-gxt-register]');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-foot [data-gxs-own] button').length === 2);
    assert.deepEqual(await own(page), { own: true, buttons: ['Back', 'Register for texting'], rows: 0 });
    assert.equal(await page.evaluate(() => document.querySelector('.gxs-foot').hidden), false);
    if (viewport.width === 375) {
      await page.waitForTimeout(800);
      const layout = await page.evaluate(() => ({ bottom: Math.round(document.querySelector('.gxs-sheet').getBoundingClientRect().bottom), foot: Math.round(document.querySelector('.gxs-foot').getBoundingClientRect().bottom) }));
      assert.deepEqual(layout, { bottom: 812, foot: 812 }, 'the footer is the bottom sheet\'s edge');
    }
    await page.click('.gxs-foot [data-gxt-back]');
    await page.waitForSelector('.gxs-step [data-gxc-start="phone"]');
    await page.waitForFunction(() => !document.querySelector('.gxs-foot [data-gxs-own] button'));
    // Registration is given the footer and draws its buttons there.
    await page.click('[data-gxc-start="phone"]');
    await page.waitForSelector('.gxs-foot [data-gxt-start]');
    await page.click('.gxs-foot [data-gxt-start]');
    await page.waitForFunction(() => window.calls.some((call) => call.action === 'registration.open'));
    assert.equal((await page.evaluate(() => window.calls.find((call) => call.action === 'registration.open'))).footer, true, 'registration draws in the sheet\'s footer');
    assert.deepEqual((await own(page)).buttons, ['Back', 'Continue']);
    await page.evaluate(() => window.submitRegistration());
    // On to what is left (email), then Back to the done page, which finishes from the footer.
    await page.waitForSelector('.gxs-step [data-gxc-email-way]');
    await page.waitForSelector('.gxs-foot [data-gxs-own] [data-gxc-back]');
    await page.click('.gxs-foot [data-gxs-own] [data-gxc-back]');
    await page.waitForSelector('.gxs-foot [data-gxc-finish]');
    assert.equal((await own(page)).rows, 0);
    await page.click('.gxs-foot [data-gxc-finish]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The appointment setup's business phone step: setting up the phone draws texting's explanation in the step, its Back
// and Register in the sheet's footer (texting-setup.js forwards ctx.footer); Back gives the footer back to the step.
test('the appointment setup\'s business phone: its explanation\'s buttons are the footer, Back gives it back', async () => {
  const browser = await launch();
  try {
    const { page, errors, onKind, on } = await appointmentPage(browser, { width: 1280, height: 800 });
    await onKind('sales');
    await page.click('[data-gxs=next]');
    await onKind('delivery');
    await page.click('[data-gxa-toggle=reminder]');
    await page.click('[data-gxs=next]');
    await on('business phone');
    await page.click('[data-gxs=next]');
    await page.waitForSelector('.gxs-foot [data-gxs-own] [data-gxt-start]');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.gxs-foot [data-gxs-own] button')].map((button) => button.textContent.trim())), ['Back', 'Register for texting']);
    assert.equal(await page.locator('.gxs-step .gxt-actions').count(), 0, 'no row of its own in the page');
    await page.click('.gxs-foot [data-gxt-back]');
    await page.waitForFunction(() => !document.querySelector('.gxs-foot[data-own]'));
    assert.deepEqual(await footer(page), { hidden: false, back: true, skip: true, next: 'Set up phone', disabled: false });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The document setup's first proposal (documents-setup.js `first`, FM-614) with a host footer: the Docs app's workflow
// (here the real doc workflow runtime, mounted by a stand-in for the Docs embed with the workflowOptions it is given)
// draws Previous, Next and Send in the sheet's footer; Previous on its first step goes back a step of the setup; the
// workflow's finish ends the setup.
const FIRST_WORKFLOW = { schema_version: 1, steps: [{ id: 'customer', title: 'Customer', items: [{ kind: 'text', writes: 'params.name', label: 'Name' }] }, { id: 'review', title: 'Review', items: [{ kind: 'text', writes: 'params.note', label: 'Note' }] }] };
const firstExperience = { id: 'test.first', version: 1, kind: 'modal', scope: 'organization', title: { key: 'gx_tf', text: 'Documents' }, tab: '', replayable: true, triggers: [],
  variant: { id: 'default', bucket: 0.1, unit: 'organization:o' }, completion: { action: null, screen: 'none', say: [], then: [] }, progress: null,
  steps: [{ id: 'before', widget: 'test-before', title: { key: 'gx_tb', text: 'Before' }, options: {}, say: [], selects: [], required: false, next: null },
    { id: 'first', widget: 'module', module: '/libraries/guided-experiences/documents-setup.js', title: { key: 'gx_tff', text: 'Your first proposal' }, options: { part: 'first' }, say: [], selects: ['first_document_id', 'first_kind'], required: false, next: null }] };
const FIRST_PAGE = PAGE.replace('<script>window.outcome=null;', `<script>
    window.Portal={navigation:{read:()=>({project:'p1',projectTab:'documents'})}};
    PlatformAPI.projects={get:async()=>({document:{data:{name:'Acme'}}})};
    const invoke=PlatformAPI.publication.invoke;PlatformAPI.publication.invoke=async(org,action,target,input)=>{window.calls.push({action});return action==='documents.setup.apply'?{value:{template_id:'tpl_x'}}:invoke(org,action,target,input);};
    window.FirstMateEmbeddableApps={mount:async(el,id,options)=>{const embed=options.params.embed;let handle=null;
      embed.onReady({
        startFromTemplate:async(template,{onFinish})=>{window.calls.push({start:template});handle=FMDocWorkflow.mount(el,{workflow:${JSON.stringify(FIRST_WORKFLOW)},audience:'internal',state:{params:{}},scope:{},onWrite(){},onComplete:()=>onFinish({id:'doc1'}),labels:{finish:'Send'},...embed.workflowOptions});return {id:'doc1'};},
        openDocument:async()=>null,workflowPosition:()=>handle?.position(),workflowBack:()=>handle?.back()});
      return {destroy(){handle?.destroy();}};}};
    FirstMateGuidedSetup.registerWidget('test-before',{render(el){el.innerHTML='<p class="before">before</p>';return {valid:()=>true};}});
    window.outcome=null;`).replace("FirstMateGuides.play('sales.team.setup'", "FirstMateGuides.play('test.first'");

for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) test(`the document setup's first proposal at ${viewport.width}: the workflow's buttons in the sheet's footer`, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: FIRST_PAGE.replace('</head>', '<script src="/libraries/doc-model/firstmate-doc-model.js"></script><script src="/libraries/doc-workflow/firstmate-doc-workflow.js"></script></head>') });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [firstExperience], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) return json({ recorded: true });
      if (url.pathname.endsWith('/complete')) return json({ result: {}, progress: { status: 'completed' } });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    await page.waitForSelector('.gxs-step .before');
    await page.click('[data-gxs=next]');
    await page.waitForSelector('.gxs-foot [data-gxs-own] [data-fmdw-continue]');
    const own = () => page.evaluate(() => [...document.querySelectorAll('.gxs-foot [data-gxs-own] button')].filter((button) => button.offsetParent).map((button) => button.textContent.trim()));
    assert.deepEqual(await own(), ['Previous', 'Next'], 'Previous (back to the setup) and Next in the footer');
    assert.equal(await page.locator('.gxs-step .fmdw-foot').isVisible(), false, 'no bar of the workflow\'s own');
    if (viewport.width === 375) {
      await page.waitForTimeout(800);
      const layout = await page.evaluate(() => ({ bottom: Math.round(document.querySelector('.gxs-sheet').getBoundingClientRect().bottom), foot: Math.round(document.querySelector('.gxs-foot').getBoundingClientRect().bottom) }));
      assert.deepEqual(layout, { bottom: 812, foot: 812 });
    }
    await page.click('.gxs-foot [data-fmdw-continue]');
    await page.waitForFunction(() => /Send/.test(document.querySelector('.gxs-foot [data-fmdw-continue]')?.textContent || ''));
    // Previous walks the workflow, then leaves it for the step before.
    await page.click('.gxs-foot [data-fmdw-back]');
    await page.waitForFunction(() => /Next/.test(document.querySelector('.gxs-foot [data-fmdw-continue]')?.textContent || ''));
    await page.click('.gxs-foot [data-fmdw-back]');
    await page.waitForSelector('.gxs-step .before');
    await page.waitForFunction(() => !document.querySelector('.gxs-foot[data-own]') && document.querySelectorAll('.gxs-step').length === 1);
    // On again, through to Send: the setup ends on the proposal.
    await page.click('[data-gxs=next]');
    await page.waitForSelector('.gxs-foot [data-gxs-own] [data-fmdw-continue]');
    await page.click('.gxs-foot [data-fmdw-continue]');
    await page.waitForFunction(() => /Send/.test(document.querySelector('.gxs-foot [data-fmdw-continue]')?.textContent || ''));
    await page.click('.gxs-foot [data-fmdw-continue]');
    await page.waitForFunction(() => window.outcome);
    assert.equal((await page.evaluate(() => window.outcome)).status, 'completed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// The Call center setup (comms.call_center_setup, only the phone) for a business already registered: it opens on the
// done page, whose Back passes the texting explanation (it only leads to registering, which is done): with no step
// before, no Back; with one, Back goes to it.
const callCenterEntry = commsLibrary.guided_experience.find((experience) => experience.id === 'comms.call_center_setup');
const callCenter = (before) => ({ ...callCenterEntry, triggers: [], replayable: true, variant: { id: 'default', bucket: 0.1, unit: 'organization:o' },
  completion: { action: null, screen: 'none', say: [], then: [] }, progress: null,
  steps: [...(before ? [{ id: 'before', widget: 'test-before', title: { key: 'gx_tb', text: 'Before' }, options: {}, say: [], selects: [], required: false, next: null }] : []),
    ...callCenterEntry.steps.map((step) => ({ ...step, next: null }))] });
const REGISTERED = `window.commsStatus={phone:{texts:true,calls:true,numbers:['+12025550100'],texting_numbers:[],registration:'approved'},email:{on:false,address:''},done:{phone:true,email:false}};`;
const CALL_CENTER_PAGE = COMMS_PAGE.replace("FirstMateGuides.play('comms.setup'", "FirstMateGuides.play('comms.call_center_setup'")
  .replace('window.outcome=null;', `${REGISTERED}FirstMateGuidedSetup.registerWidget('test-before',{render(el){el.innerHTML='<p class="before">before</p>';return {valid:()=>true};}});window.outcome=null;`);

for (const before of [false, true]) test(`the Call center for a registered business${before ? ', after another step' : ''}: Back from done passes the texting explanation`, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://fm.test/**', async (route) => {
      const url = new URL(route.request().url());
      const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, ...data }) });
      if (url.pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'text/javascript', body: await lib(url.pathname.slice(11)) });
      if (url.pathname === '/portal/') return route.fulfill({ contentType: 'text/html', body: CALL_CENTER_PAGE });
      if (url.pathname.endsWith('/experiences')) return json({ experiences: [callCenter(before)], reveals: [], faqs: null });
      if (url.pathname.endsWith('/events')) return json({ recorded: true });
      if (url.pathname.endsWith('/complete')) return json({ result: {}, progress: { status: 'completed' } });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('https://fm.test/portal/');
    if (before) { await page.waitForSelector('.gxs-step .before'); await page.click('[data-gxs=next]'); }
    await page.waitForSelector('.gxs-foot [data-gxc-finish]');
    await page.waitForFunction(() => document.querySelectorAll('.gxs-step').length === 1);
    const buttons = await own(page);
    assert.deepEqual(buttons.buttons, before ? ['Back', 'Go to the Call center'] : ['Go to the Call center']);
    if (before) {
      await page.click('.gxs-foot [data-gxc-back]');
      await page.waitForSelector('.gxs-step .before');
      assert.equal(await page.locator('[data-gxt-register]').count(), 0, 'the explanation was passed');
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
