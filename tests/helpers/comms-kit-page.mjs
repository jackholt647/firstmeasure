// A page with the real Communications files (the shared inbox comms/kit.js and kit-composer.js, a project's Comms tab,
// the Communications tab and its widgets) in front of a small comms server kept in this process (GP-745), for the
// browser tests of tests/comms-*.test.mjs and public/v1/tests. The browser's own CommsAPI talks to it, so what is sent
// is what a person's browser would send; a test holds, fails or answers any request.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../../', import.meta.url);
const require = createRequire(new URL('public/v1/package.json', root));
const { chromium } = require('playwright-core');
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const ORIGIN = 'https://fm.test';
const ORG = 'org_1';
const TYPES = { js:'text/javascript', css:'text/css', json:'application/json', svg:'image/svg+xml' };

export const launch = () => chromium.launch({ executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true });

// The declared slots, read once from the registry the server uses, and the buttons FirstMate ships in them.
let slotsAnswer = null;
async function slots(){
  if (!slotsAnswer) {
    const { tsImport } = await import(new URL('index.mjs', `file://${require.resolve('tsx/esm/api').replace(/[^/\\]*$/, '')}`).href);
    const { declarationsForClient } = await tsImport('./public/v1/platform/slots/registry.ts', new URL('package.json', root).href);
    const names = ['communications.header.end', 'comms.conversation.header.end', 'project.comms.header'];
    slotsAnswer = { declarations:declarationsForClient().filter((slot) => names.includes(slot.id)), library:{}, overlays:{}, version:'test',
      defaults:Object.fromEntries(names.map((name) => [name, JSON.parse(read(`public/v1/tests/fixtures/slots/${name}.json`)).items])) };
  }
  return slotsAnswer;
}

const view = (id, order, icon, text, filter) => ({ id, data:{ order, icon, label:{ key:`view_${id}`, text }, ...filter } });
const VIEWS = [
  view('inbox', 10, 'fa-inbox', 'Inbox', { status:'open' }), view('needs_reply', 20, 'fa-reply', 'Needs reply', { status:'open', needs_reply:true }),
  view('mine', 30, 'fa-user', 'Mine', { status:'open', owner:'me' }), view('calls', 60, 'fa-phone', 'Calls', { channel:'call' }),
  view('upcoming', 70, 'fa-paper-plane', 'Upcoming', { source:'upcoming' }), view('snoozed', 80, 'fa-clock', 'Snoozed', { snoozed:true }), view('closed', 90, 'fa-box-archive', 'Closed', { status:'closed' })
];

/** Minutes ago, as the server writes a time. */
export const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
let made = 0;
export const inbound = (text, minutes, extra = {}) => ({ id:`in_${++made}`, direction:'inbound', status:'received', text, created_at:ago(minutes), sender:{}, recipients:[], metadata:{}, ...extra });
export const outbound = (text, minutes, extra = {}) => ({ id:`out_${++made}`, direction:'outbound', status:'sent', text, created_at:ago(minutes), sender:{ name:'Sam Seller' }, recipients:[], metadata:{}, ...extra });
/** A conversation as the server stores it. `with` is who it is with. */
export function conversation(id, channel, { name = '', address = '', messages = [], ...rest } = {}){
  return { id, channel, status:'open', subject:'', project_id:'', project_title:'', contact_id:'', owner_user_id:'', snoozed_until:'', revision:0, unread_count:0, metadata:{ remote_address:address }, participants:[{ name, address, contact_id:rest.contact_id || '', type:'to' }], ...(channel === 'sms' ? { sms_status:{ state:'ok' } } : {}), messages, ...rest };
}

/** What a conversation with somebody who texted STOP carries. */
export const stop = (numbers, extra = {}) => ({ state:'opted_out', source:'inbound_stop', changed_at:ago(60), can_text:false, opted_out_numbers:numbers, can_resubscribe:true, carrier_block:true, ...extra });

/** The comms server: its conversations, every request it had (`sent`), and `hold` for an answer a test gives itself. */
function createServer({ conversations = [], calls = [], contacts = [], upcoming = [], chat = null, views = VIEWS } = {}){
  const holds = [];
  const server = {
    conversations, calls, contacts, upcoming, chat, sent:[], unagreed:new Set(), stopped:new Set(),
    /** Holds the next request `METHOD path` that matches; answer it with release() (as the server would), or fail(message). */
    hold(match){
      let settle;
      const answer = new Promise((resolve) => { settle = resolve; });
      let arrive;
      const hold = { match, answer, arrived:new Promise((resolve) => { arrive = resolve; }), take:() => arrive(), release:() => settle(null), fail:(message, status = 502) => settle({ status, body:{ ok:false, error:'send_failed', message } }) };
      holds.push(hold);
      return hold;
    },
    requests:(match) => server.sent.filter((request) => match.test(`${request.method} ${request.path}`))
  };
  const row = ({ messages, ...conversation }) => {
    const last = messages.at(-1), person = conversation.participants[0] || {};
    return { ...conversation, contact_name:person.name, contact_address:person.address, last_message:last || null, last_message_at:last?.created_at || conversation.last_message_at || ago(60) };
  };
  const store = (conversation, body) => {
    const message = { ...outbound(body.message ?? body.text, 0), subject:body.subject || '', conversation_id:conversation.id, metadata:{ ...(body.format ? { email_format:body.format } : {}) } };
    conversation.messages.push(message);
    return { ok:true, message };
  };
  server.answer = (method, path, query, body) => {
    const [head, id, tail] = path.split('/');
    if (head === 'inbox') {
      const wants = (name) => query.get(name) || '';
      const found = [...server.conversations.map(row), ...server.calls].filter((entry) => (!wants('channel') || entry.channel === wants('channel')) && (!wants('project_id') || entry.project_id === wants('project_id'))
        && (!wants('status') || entry.status === wants('status')) && (wants('owner') !== 'me' || entry.owner_user_id === 'user_1') && (wants('needs_reply') !== 'true' || entry.last_message?.direction === 'inbound')
        && (wants('snoozed') === 'true') === (!!entry.snoozed_until && new Date(entry.snoozed_until) > new Date()));
      return { ok:true, conversations:found.sort((a, b) => b.last_message_at.localeCompare(a.last_message_at)), next_cursor:null };
    }
    if (head === 'conversations') {
      const found = server.conversations.find((entry) => entry.id === id);
      if (!found) return { status:404, body:{ ok:false, error:'not_found', message:'Not found' } };
      return tail === 'reply' ? store(found, body) : { ok:true, conversation:found };
    }
    if (head === 'messages') {
      const created = conversation(`new_${++made}`, body.channel, { address:body.to[0], subject:body.subject || '', project_id:body.project_id || '' });
      created.participants = body.to.map((address) => ({ address, name:body.names?.[address]?.name || '', contact_id:'', type:'to' }));
      server.conversations.push(created);
      return store(created, body);
    }
    if (head === 'conversation-workflow') {
      const found = server.conversations.find((entry) => entry.id === body.source_id);
      if (!found) return { ok:true, workflow:{ revision:1 } };
      found.revision += 1;
      if (body.action === 'read') found.unread_count = 0;
      if (body.action === 'resolve') found.status = 'closed';
      if (body.action === 'reopen') found.status = 'open';
      if (body.action === 'assign') found.owner_user_id = body.owner_user_id;
      if (body.action === 'snooze') found.snoozed_until = body.snoozed_until;
      return { ok:true, workflow:{ revision:found.revision } };
    }
    if (head === 'projects' && tail === 'overview') return { ok:true, overview:{ channels:{}, contacts:server.contacts } };
    if (head === 'upcoming') return { ok:true, messages:server.upcoming };
    if (head === 'settings') return { ok:true, settings:{} };
    if (head === 'search') return { ok:true, results:[] };
    if (head === 'sms' && id === 'status') {
      const numbers = (query.get('phone_numbers') || '').split(','), missing = numbers.filter((number) => server.unagreed.has(number));
      const out = numbers.filter((number) => server.stopped.has(number));
      if (out.length) return { ok:true, sms_status:stop(out), numbers:[] };
      return { ok:true, sms_status:{ state:missing.length ? 'no_consent' : 'ok' }, numbers:numbers.map((number) => ({ phone_number:number, sms_status:{ state:server.unagreed.has(number) ? 'no_consent' : 'ok' } })) };
    }
    if (head === 'sms' && id === 'resubscribe') {
      const numbers = body ? body.phone_numbers : query.get('phone_numbers').split(',');
      if (!body) return { ok:true, confirmation:{ version:'1', hash:'a'.repeat(64), business:'Acme Roofing', methods:['phone', 'in_person', 'email', 'written'], statements:[['permission', 'They want texts from Acme Roofing again.'], ['service_only', 'Not for marketing.'], ['responsible', 'Acme Roofing is responsible for this.']].map(([id, text]) => ({ id, text })), numbers:numbers.map((phone_number) => ({ phone_number, source:'inbound_stop', opted_out_at:ago(60), carrier_block:true })) } };
      const status = { state:'ok', can_text:true, resubscribed_by:'Sam Seller', first_text_notice:'Reply STOP to opt out.' };
      numbers.forEach((number) => server.stopped.delete(number));
      server.conversations.forEach((item) => { if (numbers.includes(item.metadata?.remote_address)) item.sms_status = status; });
      return { ok:true, sms_status:status };
    }
    if (head === 'sms' && id === 'consents') { server.unagreed.delete(body.phone_number); server.conversations.forEach((item) => { if (item.metadata?.remote_address === body.phone_number) item.sms_status = { state:'ok' }; }); return { ok:true, consent:{ status:'opted_in' } }; }
    return { ok:true };
  };
  server.route = async (route) => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    const send = (body, status = 200) => route.fulfill({ status, contentType:'application/json', body:JSON.stringify(body) }).catch(() => {});
    if (url.pathname === '/v1/config-library/read/comms_view') return send({ ok:true, entries:views });
    const [, area, rest] = /^\/v1\/(comms|messaging|chat)\/organizations\/org_1\/(.*)$/.exec(url.pathname) || [];
    if (!area) return send({ ok:true });
    const path = area === 'chat' ? `chat:${rest.replace(/^chat\//, '')}` : rest;
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    server.sent.push({ method, path:`${path}${url.search}`, body });
    const at = holds.findIndex((hold) => hold.match.test(`${method} ${path}${url.search}`));
    if (at >= 0) {
      const [hold] = holds.splice(at, 1);
      hold.take();
      const given = await hold.answer;
      if (given) return send(given.body, given.status);
    }
    const answer = area === 'chat' ? (server.chat?.(method, path.slice(5), url.searchParams, body) || { ok:true, conversations:[] }) : server.answer(method, path, url.searchParams, body);
    return answer.status && answer.body ? send(answer.body, answer.status) : send(answer);
  };
  return server;
}

// What the portal gives these files. `off` are the things this person does not have; `phone` is what the phone status says.
function portal({ off, manages, phone, texts, route }){
  window.__off = new Set(off);
  window.__APP = { userOrgId:'org_1', orgId:'org_1', userId:'user_1', commsApiBase:'/v1/comms', platformApiBase:'/v1/platform' };
  window.__route = route; window.did = [];
  // Every poll of the page, run when a test says so and never by itself.
  const polls = new Set();
  window.PlatformAttention = { every:(ms, run) => { const poll = { run }; polls.add(poll); return { stop:() => polls.delete(poll) }; } };
  window.__poll = () => Promise.all([...polls].map((poll) => poll.run()));
  const has = (key) => !window.__off.has(key);
  const status = window.__status = { channels:{ texts, calls:'ready' }, permissions:{ manage:manages }, numbers:[], settings:{ enabled:phone }, voice_feature:phone };
  const handlers = [];
  const write = (patch) => { window.__route = Object.fromEntries(Object.entries({ ...window.__route, ...patch }).filter(([, value]) => value != null && value !== '')); window.did.push(['route', patch]); };
  window.Portal = {
    currentUser:{ id:'user_1', appEntitlements:[] }, can:has, util:{ hasPerm:(key) => manages || key !== 'manage_company_settings' }, ui:{ showToast:(...words) => window.did.push(['toast', ...words]) },
    appFlags:{ load:async () => ({}), has:(group, key) => has(`${group}.${key}`), value:(group, key, fallback) => fallback },
    CustomerPhone:{ status, dialer:{ active:false }, currentCall:null, refreshStatus:async () => status, open:async (input) => { window.did.push(['phone', input]); return true; } },
    ProjectCallTray:{ open:async (input) => { window.did.push(['call', input]); return true; } },
    topbar:{ hidePhoneSearch:(tab) => { window.did.push(['hide-search', tab]); return () => window.did.push(['show-search', tab]); } },
    assistantContext:{ told:new Map(), set(tab, detail){ this.told.set(tab, detail); } },
    navigation:{ read:() => window.__route, push:write, replace:write, write, registerSchema(){}, registerHandler:(_id, handler) => { handlers.push(handler); return () => {}; }, go(patch){ write(patch); handlers.forEach((handler) => handler.apply(window.__route)); } },
    apps:{ registerPortalApp:(app) => window.FirstMateEmbeddableApps.registerApp({ ...app, surfaces:['portal_tab'], mount:(context) => app.mount(context.root || context.roots.main, context) }) },
    tabs:{ renderTabs(){} }
  };
  window.PlatformAPI = { ...window.PlatformAPI, request:async (path) => /\/slots$/.test(path) ? window.__slots : { ok:true, groups:{} } };
}

const LIBRARIES = ['platform-ui/platform-ui.js', 'app-runtime/firstmate-embeddable-apps.js', 'app-runtime/app-chrome.js', 'conditions/conditions.js', 'app-runtime/slot-resolve.js', 'app-runtime/app-slots.js', 'audio-player/audio-player.js', 'channels-ui/channels-ui.js', 'comms-api/comms-api.js', 'apps/contacts/contact-types.js', 'apps/comms/communications-ui.js'];

/**
 * A page with the comms files, nothing mounted. Options: viewport, touch, off (keys this person does not have:
 * 'comms.sms', 'apps.live_chat', ...), manages (company settings), phone (FirstMate calling works), texts (where texting's
 * setup stands), route (the address), files (more of public/libraries), before (runs in the page before its files), held
 * (library files the test releases itself: `await release(name)`), and what the server has: conversations, calls, contacts, ...
 */
export async function openPage(browser, { viewport = { width:1200, height:800 }, touch = false, off = ['apps.live_chat'], manages = true, phone = true, texts = 'ready', route = {}, files = [], before = null, held = [], style = '', reducedMotion = 'no-preference', ...data } = {}){
  const context = await browser.newContext({ viewport, reducedMotion, ...(touch ? { hasTouch:true, isMobile:true } : {}) });
  const page = await context.newPage(), errors = [], server = createServer(data), waits = new Map();
  for (const name of held) { let open; waits.set(name, { opened:new Promise((resolve) => { open = resolve; }), open }); }
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6000);
  const scripts = [...LIBRARIES, ...files];
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;font-family:Arial}#root{height:100vh}[hidden]{display:none!important}${style}</style>${scripts.map((name) => `<script src="/libraries/${name}"></script>`).join('')}</head><body><div id="mainPanels" hidden></div><main id="root"></main></body></html>`;
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType:'text/html', body });
    if (pathname.startsWith('/v1/')) return server.route(route);
    const wait = [...waits].find(([name]) => pathname.endsWith(name));
    if (wait) await wait[1].opened;
    try { return await route.fulfill({ contentType:TYPES[pathname.split('.').pop()] || 'application/octet-stream', body:readFileSync(new URL(`public${pathname}`, root)) }); } catch { return route.fulfill({ status:404, body:'' }).catch(() => {}); }
  });
  await page.addInitScript(portal, { off, manages, phone, texts, route });
  await page.addInitScript((answer) => { window.__slots = answer; }, await slots());
  if (before) await page.addInitScript(before);
  await page.goto(`${ORIGIN}/`, { waitUntil:held.length ? 'domcontentloaded' : 'load' });
  await page.evaluate(() => { void window.AppSlots.load(); });
  return { page, server, errors, release:(name) => waits.get(name).open(), close:() => context.close() };
}

/** The shared inbox by itself, in a box as wide as `width` (or the page). */
export async function openKit(browser, { width = 0, mount = {}, ...options } = {}){
  const opened = await openPage(browser, options);
  await opened.page.evaluate(async ({ width, mount }) => {
    const host = document.getElementById('root');
    if (width) host.style.width = `${width}px`;
    window.kit = (await Portal.CommunicationsUI.inbox()).mount(host, mount);
  }, { width, mount });
  await loaded(opened.page);
  return opened;
}

/** A project's Comms tab. `project` is the project window's own object: a draft has no id. */
export async function openProjectTab(browser, { project = { id:'project_1' }, ...options } = {}){
  const opened = await openPage(browser, { ...options, files:['apps/comms/project.js', ...(options.files || [])] });
  await opened.page.evaluate((project) => {
    window.project = project;
    const host = { getProject:() => window.project, ensureProject:async () => { window.did.push(['save-project']); window.project.id = window.project.id || 'project_saved'; } };
    window.tab = Portal.CommsTab.mount({ panelRoot:document.getElementById('root'), host, project:window.project, orgId:'org_1', active:true });
  }, project);
  await loaded(opened.page);
  return opened;
}

/** The Communications tab, as the portal mounts it. */
export async function openPortalTab(browser, options = {}){
  const opened = await openPage(browser, { ...options, route:{ tab:'chat', ...options.route }, files:['apps/comms/workspace.js', 'apps/chat/app.js', ...(options.files || [])] });
  await opened.page.waitForFunction(() => window.FirstMateEmbeddableApps.getApp('portal.chat')?.mount);
  await opened.page.evaluate(async () => { window.tab = await window.FirstMateEmbeddableApps.mount(document.getElementById('root'), 'portal.chat', { surface:'portal_tab', orgId:'org_1' }); });
  await loaded(opened.page);
  return opened;
}

/** The inbox has its first answer: rows, or that there are none. */
export const loaded = (page) => page.locator('.ck-row, .ck-rows .ck-empty').first().waitFor({ state:'attached' });

// ---- What a person sees and does ---------------------------------------------------------------------------------------
export const rows = (page) => page.locator('.ck-rows .ck-row:not([data-leaving])');
export const row = (page, name) => rows(page).filter({ hasText:name });
export const names = (page) => rows(page).locator('strong').allTextContents();
/** The pane's one live layer (another may still be moving out). */
export const pane = (page) => page.locator('.ck-pane > .ck-layer:not([inert])');
export const box = (page) => pane(page).locator('[data-composer-input]');
export const send = (page) => pane(page).getByRole('button', { name:'Send', exact:true });
export const said = (page) => pane(page).locator('.ck-msg');
/** What the reply box holds, for the rich editor and a plain field alike. */
export const words = (page) => box(page).evaluate((editor) => String(editor.value ?? editor.textContent).trim());
export async function openRow(page, name){ await row(page, name).click(); await pane(page).locator('.ck-msg, .ck-mail').first().waitFor(); }
/** Send (the header's menu) and a channel in it. */
export async function start(page, channel){
  await page.getByRole('button', { name:'Send', exact:true }).first().click();
  await page.getByRole('menuitem', { name:channel, exact:true }).click();
}
export const did = (page, kind) => page.evaluate((kind) => window.did.filter(([name]) => name === kind).map(([, ...rest]) => rest), kind);
/** A background refresh, now. */
export const poll = (page) => page.evaluate(() => window.__poll());
export async function withBrowser(run){ const browser = await launch(); try { await run(browser); } finally { await browser.close(); } }
