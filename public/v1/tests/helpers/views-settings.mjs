import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Views' settings on a page of their own against the real server: every /v1 request is answered in process.
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ORIGIN = 'http://views.test';
const TYPES = { '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml', '.html':'text/html' };
const cookieValue = (set, name) => [].concat(set || []).find((one) => one.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

const HARNESS = `<!doctype html><html data-fm-theme="__THEME__"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/portal/theme.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:var(--fm-page,#f5f6f8);color:var(--fm-text,#101828)}#main{height:100vh}</style>
<script>
window.__APP={orgId:'__ORG__',userOrgId:'__ORG__',userId:'__USER__'};window.__nav=[];
window.Portal={can:(key)=>!(window.__off||[]).includes(key),util:{mayUse:()=>window.__may!==false},navigation:{navigate:(to)=>{window.__nav.push(to);}},toast:(...all)=>{(window.__toasts||=[]).push(all);}};
(()=>{const got=new Map(),file=(src)=>{const at=src.split('?')[0];if(!got.has(at))got.set(at,new Promise((ok,no)=>{const tag=document.createElement('script');tag.src=at;tag.onload=ok;tag.onerror=()=>no(new Error(at));document.head.append(tag);}));return got.get(at);};
window.FirstMateEmbeddableApps={registerApp(){},ensureFiles:async(files)=>{for(const one of files)await file(one);},stylesheet:(href,{id}={})=>new Promise((ok)=>{if(id&&document.getElementById(id))return ok();const tag=document.createElement('link');tag.rel='stylesheet';tag.id=id||'';tag.href=href;tag.onload=tag.onerror=()=>ok();document.head.append(tag);}),need:async(name)=>{const files={FirstMateFormsSettings:'/libraries/apps/settings/forms.js',FirstMateFormEditor:'/libraries/apps/settings/form-editor.js',FirstMateEditorFrame:'/libraries/editor-frame/editor-frame.js',FirstMateMessageEditor:'/libraries/message-editor/message-editor.js'};if(name==='FirstMateMessageEditor')await file('/libraries/message-editor/message-format.js');await file(files[name]);return window[name];}};})();
</script>
<script src="/libraries/platform-language/platform-language.js"></script><script src="/libraries/platform-terminology/platform-terminology.js"></script>
<script src="/libraries/platform-api/platform-api.js"></script><script src="/libraries/forms-api/forms-api.js"></script><script src="/libraries/app-runtime/app-chrome.js"></script>
<script src="/libraries/apps/crm/settings.js"></script></head><body><div id="main"></div></body></html>`;

export async function startServer({ org = '' } = {}){
  const storage = await mkdtemp(path.join(os.tmpdir(), 'firstmate-views-settings-'));
  Object.assign(process.env, { NODE_ENV:'test', PLATFORM_HEARTBEAT_DISABLED:'1', WORK_SCHEDULER_DISABLED:'1', FIRSTMEASURE_JOB_WORKERS:'0', PLATFORM_STORAGE_ROOT:path.join(storage, 'platform'), CRM_STORAGE_ROOT:path.join(storage, 'crm'), FIRSTMEASURE_STORAGE_ROOT:path.join(storage, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH:path.join(storage, 'firstmeasure', 'projects_index.sqlite'), PRICEBOOK_STORAGE_ROOT:path.join(storage, 'pricebook'), EMAIL_OUTBOUND_DISABLED:'1', V1_LOG_LEVEL:'error', CORS_ALLOWED_ORIGINS:ORIGIN });
  const { buildApp } = await import('../../src/app.js'), app = await buildApp();
  await app.ready();
  const { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } = await import('./platform-fixture.js');
  const suffix = Math.random().toString(36).slice(2, 8);
  const made = await app.inject({ method:'POST', url:'/v1/platform/auth/register', payload:{ phone:nextTestPhone(), email:`owner-${suffix}@example.test`, password:'correct horse battery staple', name:'Dana Owner', company:'Summit Roofing', organization_id:org || `org_views_${suffix}` } });
  assert.ok(made.statusCode < 400, made.body);
  const orgId = JSON.parse(made.body).organization.id, userId = JSON.parse(made.body).user?.id || '';
  const session = { session:cookieValue(made.headers['set-cookie'], 'fm_platform_session'), csrf:cookieValue(made.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId, { 'platform.lead_import':true, 'platform.website_embed_import':true, 'lead_forms.contact_form':true });
  const send = async (method, url, payload) => {
    const out = await app.inject({ method, url, payload, headers:{ cookie:`fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-platform-csrf':decodeURIComponent(session.csrf) } });
    assert.ok(out.statusCode < 400, `${method} ${url}: ${out.statusCode} ${out.body}`);
    return JSON.parse(out.body || 'null');
  };
  const crm = (method, at, payload) => send(method, `/v1/crm/organizations/${orgId}/${at}`, payload);
  const people = {};
  await crm('POST', 'presets/apply', { industry:'roofing', employees:30, capabilities:true });
  await enableExpandedPlatformFixture(orgId, { 'platform.lead_import':true, 'platform.website_embed_import':true, 'lead_forms.contact_form':true });
  for (const [key, name, role] of [['maria', 'Maria Lopez', 'sales'], ['dev', 'Dev Patel', 'sales'], ['sam', 'Sam Carter', 'office']]) {
    const user = await send('POST', `/v1/platform/organizations/${orgId}/users`, { data:{ name, email:`${key}-${suffix}@example.test`, password:'correct horse battery staple', status:'active', role, send_invite:false } });
    people[key] = user.user?.id || user.document?.id || user.id;
    assert.ok(people[key], JSON.stringify(user).slice(0, 400));
  }
  return { app, orgId, userId, session, send, crm, people, async stop(){ await app.close(); await closePlatformFixtureStores(); await (await import('../../platform/sql_store.js')).closeSqlStoresForTests(); await rm(storage, { recursive:true, force:true, maxRetries:5, retryDelay:100 }).catch(() => null); } };
}

/** A few weeks of leads from around Texas. */
export async function seedLeads(server){
  const { receiveLead } = await import('../../leads/receive.js'), { drainWorkEvents } = await import('../../work/engine.js');
  const google = { kind:'web_form', page_url:'https://summit.example.test/?utm_source=google&gclid=g1' };
  const leads = [['Alicia Moreno', '300 Cedar St, Austin, TX 78701', google], ['Tom Becker', '1550 Old Mill Rd, Austin, TX 78704', google], ['Priya Shah', '7 Lakeview Ct, Dallas, TX 75201', { kind:'web_form', page_url:'https://summit.example.test/?utm_source=facebook' }], ['Greg Olsen', '19 Fox Hollow, Austin, TX 78745', { kind:'live_chat', provider:'Live chat' }], ['Carlos Ruiz', '233 Pine Ridge, Round Rock, TX 78664', { kind:'referral' }], ['Hannah Lee', '402 Summit Ave, Dallas, TX 75204', { kind:'live_chat', provider:'Live chat' }]];
  for (const [index, [name, address, source]] of leads.entries()) await receiveLead(server.orgId, { source, contact:{ name, phone:`+1512555${2000 + index}` }, address, project_id:`views_${index}` });
  await drainWorkEvents();
}

export async function openPage(browser, server, { width = 1440, height = 900, theme = 'light', reduced = false, routes = null, init = '' } = {}){
  const context = await browser.newContext({ viewport:{ width, height }, hasTouch:width < 500, colorScheme:theme, reducedMotion:reduced ? 'reduce' : 'no-preference' });
  await context.addCookies([{ name:'fm_platform_session', value:server.session.session, url:ORIGIN }, { name:'fm_platform_session_csrf', value:server.session.csrf, url:ORIGIN }]);
  const calls = [], errors = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/page.html') return route.fulfill({ status:200, contentType:'text/html', body:HARNESS.replaceAll('__ORG__', server.orgId).replaceAll('__USER__', server.userId).replace('__THEME__', theme) });
    if (url.pathname.startsWith('/v1/')) {
      if (request.method() !== 'GET') calls.push({ method:request.method(), path:url.pathname.split(`${server.orgId}/`)[1] || url.pathname, body:request.postDataJSON?.() });
      const own = await routes?.(request, url);
      if (own) return route.fulfill({ status:own.status || 200, contentType:'application/json', body:JSON.stringify(own.body) });
      const out = await server.app.inject({ method:request.method(), url:url.pathname + url.search, payload:request.postData() || undefined, headers:{ ...request.headers(), host:'views.test' } });
      if (out.statusCode >= 400 && process.env.VIEWS_LOG) console.log('API', request.method(), url.pathname + url.search, out.statusCode, out.body.slice(0, 300));
      return route.fulfill({ status:out.statusCode, headers:{ 'content-type':String(out.headers['content-type'] || 'application/json') }, body:out.body });
    }
    try { return route.fulfill({ status:200, contentType:TYPES[path.extname(url.pathname)] || 'application/octet-stream', body:await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); } catch { return route.fulfill({ status:404, body:'' }); }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (one) => { if (one.type() === 'error' && !/Failed to load resource/.test(one.text())) errors.push(one.text()); });
  if (init) await page.addInitScript(init);
  await page.goto(`${ORIGIN}/page.html`);
  return { page, calls, errors, context, close:() => context.close() };
}
/** The window behind the gear, on a page of it. */
export async function openSettings(page, section = 'leads', sub = ''){
  await page.evaluate(async ([section, sub, orgId]) => { const S = await window.FirstMateViewsSettingsLoad(); window.__settings = S.open(section, { orgId:window.__APP.orgId, branchId:'default', page:sub, onView:(...at) => { window.__view = at; } }); }, [section, sub]);
  await page.locator('.fmst-view > *').first().waitFor();
  await page.waitForTimeout(300);
}
export async function shot(page, name){ if (!process.env.VIEWS_SHOTS) return; await mkdir(process.env.VIEWS_SHOTS, { recursive:true }); await page.screenshot({ path:path.join(process.env.VIEWS_SHOTS, `${name}.png`) }); }
