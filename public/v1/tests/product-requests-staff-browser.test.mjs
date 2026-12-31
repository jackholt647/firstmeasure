import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The staff Requests page (docs/architecture/product-requests.md, "The staff page") in a real browser against the real
// server, opened the way the staff portal opens it: index.php's own Portal object and portal_scripts/requests.js.
//   node --experimental-sqlite --import tsx --test --test-force-exit tests/product-requests-staff-browser.test.mjs
// REQUESTS_SCREENSHOTS=<dir> keeps pictures at 390, 768 and 1440 px, light and dark.
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://requests.test', API = '/v1/internal/product-requests';
const SHOTS = process.env.REQUESTS_SCREENSHOTS || '';
const TYPES = { '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGP4z8BAEmIY1TCqYfhqAAAoggH/Vn5v3QAAAABJRU5ErkJggg==', 'base64');
let app, root, browser, shell, admin, tech, customer, topics, service;
const calls = [];

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'product-requests-staff-'));
  Object.assign(process.env, {
    NODE_ENV:'test', FIRSTMATE_ENV:'test', PLATFORM_HEARTBEAT_DISABLED:'1', WORK_SCHEDULER_DISABLED:'1', FIRSTMEASURE_JOB_WORKERS:'0',
    PLATFORM_STORAGE_ROOT:path.join(root, 'platform'), INTERNAL_STORAGE_ROOT:path.join(root, 'internal'), CRM_STORAGE_ROOT:path.join(root, 'crm'),
    FIRSTMEASURE_STORAGE_ROOT:path.join(root, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH:path.join(root, 'firstmeasure', 'projects_index.sqlite'),
    PRICEBOOK_STORAGE_ROOT:path.join(root, 'pricebook'), PUBLIC_BASE_URL:ORIGIN, CORS_ALLOWED_ORIGINS:ORIGIN, EMAIL_OUTBOUND_DISABLED:'1', V1_LOG_LEVEL:'error'
  });
  const [{ buildApp }, index, launched] = await Promise.all([import('../src/app.js'), readFile(path.join(PUBLIC, 'measure/internal/index.php'), 'utf8'), chromium.launch({ executablePath:process.env.CHROME_PATH || undefined })]);
  browser = launched;
  app = await buildApp(); await app.ready();
  topics = await import('../product-requests/topics.js'); service = await import('../product-requests/service.js');
  [admin, tech, customer] = [await caller('Jo Admin', 'admin'), await caller('Tia Tech', 'technician'), await caller('Cass Customer')];
  // The staff portal's own shell: its Portal object, as index.php has it, with the parts PHP fills in given here.
  const portal = index.slice(index.indexOf('window.Portal = {'), index.indexOf('function initMapsCallback'));
  assert.ok(portal.includes('registerPlugin(plugin)') && !portal.includes('<?'));
  shell = `<!doctype html><html lang="en" data-fm-theme="__THEME__"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">__TOKENS__
    <style>:root{--primary:#d93025}body{margin:0;height:100vh;display:flex;overflow:hidden;font-family:'Segoe UI',Roboto,sans-serif}.sidebar{flex:0 0 190px}.main-content{flex:1;overflow-y:auto;display:flex;flex-direction:column;position:relative;min-width:0}@media(max-width:700px){.sidebar{display:none}}</style></head>
    <body><div class="sidebar"><div id="portalPluginNav"></div></div><div class="main-content"><div id="portalStatusBarMount" style="flex:none;height:28px"></div><div id="view-projects">Project Browser <button id="ask" onclick="window.answer=confirm('Sure?')">Ask</button></div><div id="portalPluginViews"></div></div>
    <script>window.PORTAL_CFG={endpoints:{internal:'${ORIGIN}/v1/internal'},perms:{},user:{},default_view:'projects'};const INTERNAL_LEGACY_ACTION_URL='',V1_API_BASE='${ORIGIN}/v1';${portal}document.addEventListener('DOMContentLoaded',()=>Portal.init());</script>
    <script src="/measure/internal/portal_scripts/requests.js?v=1"></script></body></html>`;
});
after(async () => {
  await browser?.close(); await app?.close();
  await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
  await rm(root, { recursive:true, force:true, maxRetries:5, retryDelay:100 }).catch(() => undefined);
});

/** The staff portal's own files ship in the measure-internal lane (docs/architecture/dev-lanes.md): read there when this checkout is without them. */
function fromLane(pathname){
  if (!pathname.startsWith('/measure/internal/')) return null;
  for (const lane of ['devpush/lane/measure-internal', 'lane/measure-internal', 'origin/lane/measure-internal']) {
    try { return execFileSync('git', ['show', `${lane}:public${pathname}`], { cwd:PUBLIC, stdio:['ignore', 'pipe', 'ignore'] }); } catch { /* the next name for it */ }
  }
  return null;
}
async function caller(name, role){
  const { nextTestPhone } = await import('./helpers/platform-fixture.js');
  const suffix = Math.random().toString(36).slice(2, 9), email = `${suffix}@example.test`, orgId = `org_${suffix}`;
  const made = await app.inject({ method:'POST', url:'/v1/platform/auth/register', payload:{ phone:nextTestPhone(), email, password:'correct horse battery staple', name, company:`${name} Co`, organization_id:orgId } });
  assert.equal(made.statusCode, 201, made.body);
  const cookie = String(made.headers['set-cookie']).match(/fm_platform_session=[^;,]+/)[0];
  const csrf = (await app.inject({ method:'GET', url:'/v1/platform/auth/session', headers:{ cookie } })).json().csrf_token;
  if (role) {
    await (await import('../internal/storage.js')).saveInternalUser({ email, name, status:'active', role });
    const storage = await import('../platform/storage.js'), identity = await storage.findIdentityByEmail(email);
    await storage.readOrganization('legacy_internal').catch(() => storage.createOrganization({ id:'legacy_internal', name:'Internal staff' }));
    const user = await storage.upsertDocument('legacy_internal', 'users', { id:`staff_${suffix}`, data:{ email, name }, email, name, role:'owner', status:'active' });
    await storage.addIdentityMembership(String(identity.id), 'legacy_internal', String(user.id), 'owner');
  }
  return { cookie, csrf, orgId, email };
}
/** Someone at a company sends something, so many days ago. */
async function send(company, person, type, text, { source = 'settings', days = 0, context, title } = {}){
  const id = company.toLowerCase().replace(/\W+/g, '_'), user = person.toLowerCase().replace(/\W+/g, '_');
  const sent = await service.submitRequest({ orgId:id, userId:user, identity:{ email:`${user}@${id}.example.test`, name:person }, user:{ name:person }, organization:{ name:company } }, { type, text, title, context }, { source });
  if (days) await (await import('../product-requests/storage.js')).productRequestStore().prepare('UPDATE product_requests SET created_at=? WHERE id=?').run(new Date(Date.now() - days * 86400000).toISOString(), sent.id);
  return { ...sent, topic:(await topics.readRequest(sent.id)).topic_id };
}
const empty = async () => { const db = (await import('../product-requests/storage.js')).productRequestStore(); for (const table of ['product_requests', 'product_request_topics', 'product_request_events', 'product_request_keys']) await db.prepare(`DELETE FROM ${table}`).run(); };
/** Three companies ask for one thing in different words, and there is more. */
async function seed(){
  await empty();
  const [qr, scan, code] = [
    await send('Summit Roofing', 'Ann Diaz', 'idea', 'Print a QR code on invoices. Homeowners would scan it and pay.', { title:'QR code on invoices', days:20, context:{ app:'Financials', screen:'Invoice 1042', path:'/portal/?tab=finance', device:'desktop' } }),
    await send('Oak Ridge Exteriors', 'Bob Lin', 'idea', 'Can we get a scan to pay picture on the PDF?', { source:'assistant', days:6 }),
    await send('Lakeside Roofing', 'Cat Moss', 'problem', 'Customers keep asking for a code to pay the bill with', { source:'help', days:2 })
  ];
  await send('Summit Roofing', 'Dan Fox', 'problem', 'The calendar shows the wrong day after I drag an event', { days:45, source:'api' });
  const twice = await send('Oak Ridge Exteriors', 'Bob Lin', 'idea', 'Dark mode for the crew app', { days:1 });
  const twin = await send('Oak Ridge Exteriors', 'Eve Hart', 'idea', 'Night colours on the crew phones please', { days:0 });
  await topics.mergeTopics(twice.topic, [twin.topic], 'Al');
  return { qr:qr.topic, scan:scan.topic, code:code.topic, dark:twice.topic };
}

async function open(who, { width = 1280, height = 820, hash = '', theme = 'light', coarse = false, handle } = {}){
  const context = await browser.newContext({ viewport:{ width, height }, hasTouch:coarse, isMobile:coarse, reducedMotion:'no-preference' });
  // This page is not https, where a browser has no clipboard.
  await context.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value:{ text:'', async writeText(text){ this.text = text; }, async readText(){ return this.text; } } }); });
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname === 'cdnjs.cloudflare.com' ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/measure/internal/') return route.fulfill({ contentType:'text/html', body:shell.replace('__THEME__', theme).replace('__TOKENS__', theme === 'dark' ? '<link rel="stylesheet" href="/portal/theme.css">' : '') });
    if (url.pathname.startsWith('/v1/')) {
      calls.push(`${request.method()} ${url.pathname}${url.search}`);
      if (await handle?.(route, url, request)) return;
      const answer = await app.inject({ method:request.method(), url:url.pathname + url.search, payload:request.postData() || undefined, headers:{ ...request.headers(), host:'requests.test', cookie:who.cookie, ...(request.method() === 'GET' ? {} : { origin:ORIGIN }) } });
      return route.fulfill({ status:answer.statusCode, contentType:String(answer.headers['content-type'] || 'application/json'), body:answer.rawPayload });
    }
    const body = await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))).catch(() => fromLane(url.pathname));
    return body ? route.fulfill({ contentType:TYPES[path.extname(url.pathname)] || 'application/octet-stream', body }) : route.fulfill({ status:404, body:'' });
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(`${ORIGIN}/measure/internal/${hash}`);
  return { page, errors, close:() => context.close() };
}
const rowsOf = (page) => page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((row) => [Number(row.querySelector('[data-count] b').textContent), row.querySelector('.fms-name b').textContent]));
const rowOf = (page, id) => page.locator(`[data-dg-row="${id}"]`);
const said = (page, words) => page.locator('.fmr-totals', { hasText:words }).waitFor();
const panel = (page) => page.locator('.fmsp.in');
const until = async (check, what) => { for (let i = 0; i < 80; i += 1) { if (await check()) return; await new Promise((done) => setTimeout(done, 50)); } assert.fail(what); };
async function shot(page, name){ if (!SHOTS) return; await mkdir(SHOTS, { recursive:true }); await page.waitForTimeout(450); await page.screenshot({ path:path.join(SHOTS, `${name}.png`) }); }

test('the list says how many companies asked, and search, filters and sort narrow it by link', async () => {
  const ids = await seed();
  const { page, errors, close } = await open(admin);
  // The portal's own confirm() still answers at once after the page has loaded the platform's dialogs.
  await page.locator('#nav-requests').click();
  await rowOf(page, ids.qr).waitFor();
  assert.equal(new URL(page.url()).hash, '#requests');
  assert.deepEqual(await page.evaluate(() => [String(window.confirm).includes('native code'), String(window.alert).includes('native code'), typeof PlatformUI.confirm]), [true, true, 'function']);
  await said(page, '5 topics, 6 requests, 5 people, 3 companies');
  assert.equal((await rowsOf(page)).length, 5);
  await page.locator('[data-search]').fill('scan pay');
  await said(page, '2 topics, 2 requests, 2 people, 2 companies');
  assert.equal(new URL(page.url()).hash, '#requests?q=scan+pay');
  await page.locator('[data-search]').fill('');
  await said(page, '5 topics');

  const choose = async (filter, ...choices) => {
    await page.locator('[data-act="filters"]').click(); await page.getByRole('menuitem', { name:filter }).click();
    for (const choice of choices) await page.getByRole('menuitemcheckbox', { name:choice, exact:filter !== 'Company' }).click();
    await page.keyboard.press('Escape');
  };
  for (const [filter, choice, found, part] of [['Type', 'Problem', '2 topics', 'type=problem'], ['Status', 'Planned', '0 topics', 'status=planned'], ['Source', 'Assistant', '1 topic,', 'source=assistant'], ['Company', 'Lakeside Roofing', '1 topic,', 'organization_id=lakeside_roofing']]) {
    await choose(filter, choice); await said(page, found);
    assert.ok(page.url().includes(part), page.url());
    await page.locator(`.fmr-chip:not(.going) [data-clear]`).click();
    await said(page, '5 topics');
  }
  await page.locator('[data-act="filters"]').click(); await page.getByRole('menuitem', { name:'Date' }).click(); await page.getByRole('menuitemradio', { name:'Last 7 days' }).click();
  await said(page, '3 topics');
  await page.locator('[data-filter="date"]').click(); await page.getByRole('menuitemradio', { name:'Between two days' }).click();
  const day = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  await page.evaluate(([from, to]) => { for (const [name, value] of [['from', to], ['to', from]]) { const field = document.querySelector(`.pp-form [name="${name}"]`); field.value = value; field.dispatchEvent(new Event('input', { bubbles:true })); } }, [day(50), day(10)]);
  await page.getByRole('button', { name:'Show' }).click();
  await said(page, '2 topics');
  assert.ok(page.url().includes(`from=${day(50)}&to=${day(10)}`), 'two days the wrong way round are put right');
  await page.locator('[data-clear="date"]').click(); await said(page, '5 topics');

  await page.locator('[data-act="sort"]').click(); await page.getByRole('menuitemradio', { name:'Oldest' }).click();
  await until(async () => (await rowsOf(page))[0][1].startsWith('The calendar'), 'oldest first');
  await page.goto(`${ORIGIN}/measure/internal/#requests?type=idea&sort=latest`); await page.reload();
  await said(page, '3 topics');
  assert.match((await rowsOf(page))[0][1], /^Dark mode/);
  assert.equal(await page.locator('.fmr-chip').innerText(), 'Idea');
  await page.locator('[data-search]').fill('nothing like it'); await page.getByText('Nothing found').waitFor();
  await page.locator('[data-act="clear"]').click(); await said(page, '5 topics');
  // A page asked for before this one, still loading, does not take the address away when it is done.
  await page.evaluate(() => { window.Projects = { onShowProjects:() => new Promise((done) => { window.endSlow = done; }) }; window.slow = Portal.switchView('projects'); document.getElementById('nav-requests').click(); });
  await page.locator('#view-requests').waitFor({ state:'visible' }); await page.evaluate(async () => { endSlow(); await slow; delete window.Projects; });
  assert.match(new URL(page.url()).hash, /^#requests/);
  // Another page of the portal has its own address, and Back returns here.
  await page.evaluate(() => Portal.switchView('projects')); assert.equal(new URL(page.url()).hash, '');
  await page.goBack(); await page.locator('#view-requests').waitFor({ state:'visible' });
  assert.deepEqual(errors, []);
  await close();
});

test('more rows load as the list is scrolled, each once, and a refresh changes only what differs', async () => {
  await empty();
  for (let i = 0; i < 65; i += 1) await send(`Company ${i % 7}`, `Person ${i}`, 'idea', `Wish number ${i}`, { days:i / 10 });
  const { page, errors, close } = await open(admin, { hash:'#requests?sort=latest' });
  await said(page, '65 topics');
  assert.equal(await page.locator('[data-dg-row]').count(), 50);
  await page.locator('[data-list]').evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await until(async () => await page.locator('[data-dg-row]').count() === 65, 'the rest loads');
  assert.equal(new Set((await rowsOf(page)).map(([, title]) => title)).size, 65);
  await page.locator('[data-dg-row]').nth(40).evaluate((row) => { window.kept = row; row.closest('[data-list]').scrollTop = 900; });
  await send('Company 9', 'New Person', 'idea', 'Something new');
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 60000; window.dispatchEvent(new Event('focus')); });
  await said(page, '66 topics');
  assert.deepEqual(await page.evaluate(() => [window.kept.isConnected, document.querySelector('[data-list]').scrollTop > 700]), [true, true]);
  assert.deepEqual(errors, []);
  await close();
});

test('a topic opens by link with every request in the person’s words, and Back closes it', async () => {
  const ids = await seed();
  // With a picture, sent by a real customer through the form's own route.
  const boundary = 'x779', headers = { cookie:customer.cookie, origin:ORIGIN, 'x-platform-csrf':customer.csrf };
  const file = (await app.inject({ method:'POST', url:`/v1/product-requests/organizations/${customer.orgId}/attachments`, headers:{ ...headers, 'content-type':`multipart/form-data; boundary=${boundary}` }, payload:Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from(`\r\n--${boundary}--\r\n`)]) })).json().attachment;
  const sent = await app.inject({ method:'POST', url:`/v1/product-requests/organizations/${customer.orgId}/requests`, headers, payload:{ input:{ type:'question', text:'How do I change <b>my logo</b>?', media_ids:[file.media_id] }, idempotencyKey:'one' } });
  assert.equal(sent.statusCode, 200, sent.body);
  const question = (await topics.readRequest(sent.json().value.id)).topic_id;

  const { page, errors, close } = await open(admin, { hash:`#requests/${ids.dark}` });
  await panel(page).getByText('Night colours on the crew phones please', { exact:true }).waitFor();
  assert.equal(await panel(page).locator('.fmr-title').inputValue(), 'Dark mode for the crew app');
  assert.equal(await panel(page).locator('.fmr-request').count(), 2);
  assert.equal(await panel(page).locator('.fmr-companies').count(), 0, 'one company is not listed again');
  await panel(page).locator('[data-sp-close]').click(); await page.locator('.fmsp').waitFor({ state:'detached' });
  assert.equal(new URL(page.url()).hash, '#requests');
  await rowOf(page, question).click();
  await panel(page).getByText('How do I change <b>my logo</b>?').waitFor();
  assert.equal(new URL(page.url()).hash, `#requests/${question}`);
  assert.equal(await panel(page).locator('.fmr-unsent').getAttribute('aria-label'), 'Not emailed to support: no address to reply to');
  await until(() => panel(page).locator('.fmr-picture img').evaluate((image) => image.naturalWidth > 0), 'the picture shows');
  await panel(page).locator('.fmr-picture').click(); await page.locator('.fmr-view.in .fm-image-viewer img').waitFor();
  await page.keyboard.press('Escape'); await page.locator('.fmr-view').waitFor({ state:'detached' });
  assert.equal(await page.locator('.fmsp.in').count(), 1, 'Escape closed the picture, not the topic');
  await rowOf(page, ids.qr).click(); await panel(page).getByText('Homeowners would scan it').waitFor();
  assert.match(await panel(page).locator('.fmr-request footer').innerText(), /Settings\s*Invoice 1042/);
  await page.goBack(); await panel(page).getByText('my logo').waitFor();
  await page.goBack(); await page.locator('.fmsp').waitFor({ state:'detached' });
  await page.goForward(); await panel(page).getByText('my logo').waitFor();
  await page.goto(`${ORIGIN}/measure/internal/#requests/top_nothere`); await page.reload(); await page.getByText('This request is not here.').waitFor();
  assert.deepEqual(errors, []);
  await close();
});

test('rename, status, type and note, and what someone else changed first is shown without losing what was typed', async () => {
  const ids = await seed();
  const { page, errors, close } = await open(admin, { hash:`#requests/${ids.qr}` });
  const title = panel(page).locator('.fmr-title'), now = async () => (await topics.readTopic(ids.qr)).topic;
  await panel(page).getByText('Homeowners would scan it').waitFor();
  await title.fill('Scan to pay'); await title.press('Enter');
  await rowOf(page, ids.qr).getByText('Scan to pay').waitFor();
  await panel(page).locator('[data-act="topic-status"]').click(); await page.getByRole('menuitemradio', { name:'Planned', exact:true }).click();
  await rowOf(page, ids.qr).getByText('Planned').waitFor();
  await panel(page).locator('[data-act="topic-type"]').click(); await page.getByRole('menuitemradio', { name:'Problem' }).click();
  await panel(page).locator('[data-field="note"]').fill('Ask Sam'); await title.focus();
  await until(async () => { const topic = await now(); return topic.note === 'Ask Sam' && topic.type === 'problem' && topic.status === 'planned' && topic.updated_by === 'Jo Admin'; }, 'all four are saved');
  await title.fill('Not this'); await title.press('Escape');
  assert.equal(await title.inputValue(), 'Scan to pay'); assert.equal(await page.locator('.fmsp.in').count(), 1);

  // Someone else changed another part: this change is simply saved after it.
  await topics.updateTopic(ids.qr, { status:'done' }, 'Al');
  await title.fill('Scan and pay'); await title.press('Enter');
  await until(async () => (await now()).title === 'Scan and pay', 'saved over a change to something else');
  assert.equal((await now()).status, 'done');
  // The same part: theirs is shown, what was typed stays, and nothing is written until the person says which.
  await topics.updateTopic(ids.qr, { title:'Pay by phone' }, 'Al');
  await title.fill('Pay with a code'); await title.press('Enter');
  await panel(page).locator('[data-take="title"]', { hasText:'Pay by phone' }).waitFor();
  assert.equal(await title.inputValue(), 'Pay with a code'); assert.equal((await now()).title, 'Pay by phone');
  await panel(page).locator('[data-mine="title"]').click();
  await until(async () => (await now()).title === 'Pay with a code', 'mine is kept');
  await panel(page).locator('.fmr-clash').waitFor({ state:'detached' });
  await topics.updateTopic(ids.qr, { note:'Al knows' }, 'Al');
  await panel(page).locator('[data-field="note"]').fill('Jo knows'); await title.focus();
  await panel(page).locator('[data-take="note"]').click();
  assert.equal(await panel(page).locator('[data-field="note"]').inputValue(), 'Al knows'); assert.equal((await now()).note, 'Al knows');
  await panel(page).locator('[data-act="history"]').click();
  assert.match(await panel(page).locator('.fmr-history').innerText(), /Al changed the note[\s\S]*Jo Admin renamed it from “Pay by phone”/);
  assert.deepEqual(errors, []);
  await close();
});

test('three companies merged say 3, and undo, take out and dragging put requests where they belong', async () => {
  const ids = await seed();
  const { page, errors, close } = await open(admin, { hash:'#requests' });
  const count = async (id) => (await topics.readTopic(id)).topic.organizations;
  const shows = (id, value) => until(async () => await rowOf(page, id).locator('[data-count] b').innerText().catch(() => '') === String(value), `${id} shows ${value}`);
  await rowOf(page, ids.qr).waitFor();
  await rowOf(page, ids.qr).locator('[data-pick]').click(); await rowOf(page, ids.scan).locator('[data-pick]').click(); await rowOf(page, ids.code).locator('[data-pick]').click();
  await page.locator('.fmr-bar.in', { hasText:'3 selected' }).waitFor();
  await shot(page, 'selected-1280');
  await page.locator('.fmr-bar [data-act="merge"]').click(); await page.getByRole('menuitem', { name:/QR code on invoices/ }).click();
  await shows(ids.qr, 3); await said(page, '3 topics, 6 requests');
  assert.deepEqual((await rowsOf(page))[0], [3, 'QR code on invoices'], 'the most asked for is first');
  assert.equal(await page.locator('.fmr-bar.in').count(), 0);
  await page.locator('.fmr-toast-act', { hasText:'Undo' }).click();
  await said(page, '5 topics'); await shows(ids.qr, 1); assert.equal(await count(ids.scan), 1);

  // A range with Shift, and one status for all of it.
  const shown = await page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((row) => row.dataset.dgRow));
  await rowOf(page, shown[0]).locator('[data-pick]').click(); await rowOf(page, shown[2]).locator('[data-pick]').click({ modifiers:['Shift'] });
  await page.locator('.fmr-bar.in', { hasText:'3 selected' }).waitFor();
  await page.locator('.fmr-bar [data-act="bar-status"]').click(); await page.getByRole('menuitemradio', { name:'Planned', exact:true }).click();
  await until(async () => (await Promise.all(shown.slice(0, 3).map((id) => topics.readTopic(id)))).every(({ topic }) => topic.status === 'planned'), 'all three are planned');
  await page.locator('.fmr-bar.in').waitFor({ state:'detached' });

  // One row dropped on another joins it, without opening it.
  const from = await rowOf(page, ids.scan).boundingBox(), to = await rowOf(page, ids.qr).boundingBox();
  await page.mouse.move(from.x + 400, from.y + 20); await page.mouse.down(); await page.mouse.move(from.x + 420, from.y + 34, { steps:4 }); await page.mouse.move(to.x + 400, to.y + 24, { steps:6 });
  await page.locator('.fmr-over').waitFor(); await shot(page, 'dragging-1280'); await page.mouse.up();
  await shows(ids.qr, 2); assert.equal(await page.locator('.fmsp').count(), 0);
  await page.mouse.move(from.x + 400, to.y + 20); await page.mouse.down(); await page.mouse.move(from.x + 400, to.y + 90, { steps:5 }); await page.keyboard.press('Escape'); await page.waitForTimeout(200); await page.mouse.up();
  await page.waitForTimeout(250); assert.equal(await page.locator('.fmr-ghost,.fmsp').count(), 0, 'Escape lets go');

  // An older merge is undone from the topic's history; one request is taken out on its own.
  await topics.mergeTopics(ids.qr, [ids.code], 'Al');
  await rowOf(page, ids.qr).click(); await panel(page).locator('.fmr-request', { hasText:'Customers keep asking' }).waitFor();
  assert.deepEqual(await panel(page).locator('.fmr-companies [role="listitem"]').allInnerTexts(), ['Lakeside Roofing', 'Oak Ridge Exteriors', 'Summit Roofing']);
  await panel(page).locator('[data-act="history"]').click(); await panel(page).locator(`[data-unmerge="${ids.scan}"]`).click();
  await until(async () => await panel(page).locator('.fmr-request').count() === 2, 'its request went back');
  assert.equal(await count(ids.scan), 1); assert.equal(await panel(page).locator(`[data-unmerge="${ids.scan}"]`).count(), 0);
  await panel(page).locator('.fmr-request', { hasText:'Customers keep asking' }).locator('[data-split]').click();
  await until(async () => await panel(page).locator('.fmr-request').count() === 1, 'one is taken out');
  assert.equal(await count(ids.qr), 1); assert.equal(await panel(page).locator('[data-split]').count(), 0, 'the last one stays');
  await page.locator('.fmr-toast-act', { hasText:'Open' }).click(); await panel(page).locator('.fmr-request', { hasText:'Customers keep asking' }).waitFor();

  // Merged by someone else meanwhile: said, and the list is read again.
  await topics.mergeTopics(ids.qr, [ids.scan], 'Al');
  await panel(page).locator('[data-sp-close]').click();
  await rowOf(page, ids.scan).locator('[data-pick]').click(); await rowOf(page, ids.dark).locator('[data-pick]').click();
  await page.locator('.fmr-bar [data-act="merge"]').click(); await page.getByRole('menuitem', { name:/Dark mode/ }).click();
  await page.locator('#fmToast', { hasText:'Changed by someone else' }).waitFor(); await rowOf(page, ids.scan).waitFor({ state:'detached' });
  assert.deepEqual(errors, []);
  await close();
});

test('keys for agents: made, shown once, copied and revoked', async () => {
  await seed();
  const { page, errors, close } = await open(admin, { hash:'#requests' });
  await page.locator('[data-act="keys"]').click(); await panel(page).getByText('No keys').waitFor();
  await panel(page).locator('[name="name"]').fill('indexer'); await panel(page).getByRole('radio', { name:'Read and write' }).click(); await panel(page).locator('[name="days"]').selectOption('30');
  await panel(page).getByRole('button', { name:'Make key' }).click();
  const key = await panel(page).locator('code').innerText();
  assert.match(key, /^fmpr_/);
  await panel(page).locator('[data-act="copy"]').click(); await panel(page).getByText('Copied').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), key);
  assert.match(await panel(page).locator('.fmr-key-list').innerText(), /indexer\s*Read and write, until/);
  const ask = () => app.inject({ method:'GET', url:`${API}/topics`, headers:{ authorization:`Bearer ${key}` } });
  assert.equal((await ask()).statusCode, 200);
  await shot(page, 'keys-1280');
  await panel(page).locator('[data-sp-close]').click(); await page.locator('.fmsp').waitFor({ state:'detached' });
  await page.locator('[data-act="keys"]').click(); await panel(page).getByText('indexer').waitFor();
  assert.equal(await panel(page).locator('code').count(), 0, 'it is not shown again');
  await panel(page).locator('[data-revoke]').click(); await page.locator('[data-confirm="yes"]').click();
  await panel(page).getByText('No keys').waitFor(); assert.equal((await ask()).statusCode, 401);
  assert.deepEqual(errors, []);
  await close();
});

test('a customer or a technician sees nothing, and a page that cannot be read says so and tries again', async () => {
  await seed();
  const mine = await readFile(path.join(PUBLIC, 'measure/internal/index.php'), 'utf8'), index = mine.includes('portal_scripts/requests.js') ? mine : String(fromLane('/measure/internal/index.php'));
  assert.match(index, /<\?php if \(\$isFullAdmin\): \?>(?:(?!<\?php endif).)*portal_scripts\/requests\.js/s, 'printed for administrators only');
  for (const who of [tech, customer]) {
    const { page, close } = await open(who, { hash:'#requests' });
    await page.getByText('Only FirstMate administrators can open this.').waitFor();
    assert.equal(await page.locator('[data-dg-row]').count(), 0); assert.equal(await page.locator('[data-search]').isVisible(), false);
    await close();
  }
  let broken = true;
  const { page, close } = await open(admin, { hash:'#requests', handle:async (route, url) => { if (!broken || !url.pathname.endsWith('/topics')) return false; await route.fulfill({ status:500, contentType:'application/json', body:'{"message":"Busy just now."}' }); return true; } });
  await page.getByText('Busy just now.').waitFor(); broken = false;
  await page.locator('[data-act="retry"]').click(); await said(page, '5 topics');
  await close();
});

test('it fits a phone and a tablet: rows are items and the panel comes up over the list', async () => {
  const ids = await seed();
  await topics.mergeTopics(ids.qr, [ids.scan, ids.code], 'Al');
  for (const [width, height, theme] of [[280, 600, 'light'], [390, 780, 'light'], [390, 780, 'dark'], [768, 1000, 'light'], [1440, 900, 'light'], [1440, 900, 'dark']]) {
    const { page, errors, close } = await open(admin, { width, height, theme, coarse:width < 500, hash:'#requests?type=idea,problem' });
    await rowOf(page, ids.qr).waitFor();
    const narrow = width < 500, name = `${width}-${theme}`;
    assert.equal(await page.locator('.fmdg-item[data-dg-row]').count() > 0, narrow || width === 768 && await page.locator('.fmr').evaluate((el) => el.clientWidth < 640));
    assert.equal(await page.evaluate(() => document.querySelector('.fmr').scrollWidth <= document.querySelector('.fmr').clientWidth), true, `${width} px: nothing is wider than the page`);
    await shot(page, `list-${name}`);
    await rowOf(page, ids.qr).click(); await panel(page).getByText('Homeowners would scan it').waitFor();
    assert.equal(await page.locator('.fmsp.narrow').count(), await page.locator('.fmr').evaluate((el) => el.clientWidth < 720) ? 1 : 0);
    assert.equal(await panel(page).locator('[data-sp-body]').evaluate((body) => body.scrollWidth <= body.clientWidth), true);
    await shot(page, `topic-${name}`);
    await panel(page).locator('[data-sp-close]').click(); await page.locator('.fmsp').waitFor({ state:'detached' });
    await rowOf(page, ids.qr).locator('[data-pick]').click(); await rowOf(page, ids.dark).locator('[data-pick]').click(); await page.locator('.fmr-bar.in').waitFor();
    if (narrow) { const bar = await page.locator('.fmr-bar').boundingBox(); assert.ok(bar.x >= 0 && bar.x + bar.width <= width, 'the bar fits'); await shot(page, `picked-${name}`); }
    assert.deepEqual(errors, []);
    await close();
  }
});
