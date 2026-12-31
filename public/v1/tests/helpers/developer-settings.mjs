import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Settings › Developer Settings (libraries/apps/settings/developer.js) on a server of our own: the switches, presets and
// permission sets of one company, kept and changed as the real routes do (platform/api.ts, workforce/api.ts).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', '..');
const at = (file) => path.join(root, file);
const node = (key, label, more = {}) => ({ key, label, kind:'feature', type:'boolean', default:true, parent:'', requires:[], options:[], category:'', description:'', ancestors:more.parent ? [more.parent] : [], ...more });
const permission = (key, label, parent) => ({ ...node(`permission.${key}`, label, { parent }), kind:'permission', type:null, default:null, permission_key:key, stores_value:false });

export const definitions = [
  node('platform.expanded_access', 'Platform access', { category:'Platform' }),
  node('platform.more_apps', 'More Apps', { category:'Platform' }),
  node('platform.advanced_app_menu', 'App menu', { category:'Platform' }),
  node('platform.button', 'New button', { category:'Platform', type:'select', default:'menu', options:[['menu', 'Shows a menu'], ['project', 'Starts a project'], ['report', 'Orders a report'], ['none', 'Is not there']] }),
  node('platform.units', 'Units', { category:'Platform', type:'select', default:'feet', options:[['feet', 'Feet'], ['metres', 'Metres']] }),
  node('apps.crm', 'CRM', { kind:'app', category:'Sales', requires:['platform.expanded_access'], description:'Leads and pipelines.' }),
  node('crm.lists', 'Call lists', { parent:'apps.crm' }),
  node('crm.dialer', 'Power dialer', { parent:'crm.lists', requires:['apps.phone'] }),
  node('crm.days', 'Days kept', { parent:'apps.crm', type:'number', default:30, min:1, step:1 }),
  node('crm.columns', 'Columns', { parent:'apps.crm', type:'multi_select', default:'name,phone', options:[['name', 'Name'], ['phone', 'Phone'], ['email', 'Email']] }),
  node('apps.phone', 'Phone', { kind:'app', category:'Sales', requires:['platform.expanded_access'] }),
  node('apps.coach', 'Call coach', { kind:'app', category:'Sales', requires:['apps.phone'] }),
  node('other.loose', 'Loose end'),
  node('equipment.trucks', 'Trucks', { parent:'' }),
  permission('view_leads', 'View leads', 'apps.crm'), permission('crm.leads.own', 'See own leads', 'apps.crm'), permission('make_calls', 'Make calls', 'apps.phone')
];

export function company(){
  const values = Object.fromEntries(definitions.filter((one) => one.stores_value !== false).map((one) => [one.key, one.default]));
  Object.assign(values, { 'apps.phone':false, 'apps.coach':false, 'crm.dialer':false });
  const preset = (id, name, changes, more = {}) => ({ id, name, description:'', builtin:true, values:{ ...values, ...changes }, ...more });
  const role = (id, name, permissions, more = {}) => ({ id, name, description:'', status:'active', is_system:false, revision:1, permissions, ...more });
  return {
    calls:[], fail:null, values, signup:'', placements:{ 'portal.crm':'more', 'portal.phone':'hidden' },
    presets:[preset('sales', 'Sales', { 'apps.phone':true, 'other.loose':false, 'platform.button':'project', 'platform.more_apps':false }), preset('same', 'As it is', {})],
    roles:[role('admin', 'Administrator', { '*':true }, { is_system:true }), role('rep', 'Rep', { view_leads:true }, { is_system:true }), role('mine', 'Night team', { view_leads:true, make_calls:false, 'older.thing':true }), role('everything', 'Everything', { '*':true })],
    my:['admin']
  };
}

export async function openDeveloper(browser, { data = company(), size = 'desktop', dark = false, section = '', page:sub = '' } = {}){
  const phone = size === 'phone';
  const context = await browser.newContext({ viewport:phone ? { width:390, height:844 } : { width:1040, height:860 }, colorScheme:dark ? 'dark' : 'light', isMobile:phone, hasTouch:phone });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.endsWith('.js')) return route.fulfill({ contentType:'text/javascript', body:'' });
    if (!url.pathname.startsWith('/v1/')) return route.fulfill({ contentType:'text/html', body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="host"></div></body></html>' });
    const where = url.pathname.replace(/^.*\/organizations\/org_test\//, ''), method = request.method(), body = request.postDataJSON?.() || {};
    const reply = (json, status = 200) => route.fulfill({ status, contentType:'application/json', body:JSON.stringify(json) });
    if (method !== 'GET') data.calls.push({ key:`${method} ${where}`, body });
    if (method !== 'GET' && data.fail) { const message = data.fail; data.fail = null; return reply({ ok:false, error:'refused', message }, 409); }
    const state = () => ({ ok:true, definitions, raw:data.values, effective_by_key:{}, reasons:{}, ...solve(data.values), presets:data.presets, signup_preset_id:data.signup, test_admin:true });
    if (where === 'capabilities') { if (method === 'PUT') Object.assign(data.values, body.values); return reply(state()); }
    if (where === 'capabilities/presets') { data.presets.push({ id:'made', builtin:false, name:body.name, description:body.description, values:{ ...data.values } }); return reply({ ok:true }); }
    if (where === 'capabilities/signup-preset') { data.signup = body.preset_id; return reply({ ok:true }); }
    if (where.startsWith('capabilities/presets/')) { const id = where.split('/')[2], found = data.presets.find((one) => one.id === id); if (method === 'DELETE') data.presets = data.presets.filter((one) => one !== found); else Object.assign(found, body); return reply({ ok:true }); }
    if (where === 'app-flags') { if (body.app_placements) data.placements = body.app_placements; return reply({ ok:true, app_placements:data.placements, raw:{}, effective:{} }); }
    if (where === 'access/me') return reply({ ok:true, access_profile:{ access_role_ids:data.my, effective_permissions:Object.assign({}, ...data.my.map((id) => data.roles.find((one) => one.id === id)?.permissions)) } });
    if (where === 'access/roles') { if (method === 'POST') { const made = { id:`set_${data.roles.length}`, status:'active', is_system:false, revision:1, description:'', ...body }; data.roles.push(made); return reply({ ok:true, role:made }); } return reply({ ok:true, roles:data.roles }); }
    if (where.startsWith('access/roles/')) {
      const found = data.roles.find((one) => one.id === where.split('/')[2]);
      if (method === 'PATCH') { if (body.expected_revision !== found.revision) return reply({ ok:false, error:'access_role_revision_conflict', message:'Access role revision does not match.' }, 409); const { expected_revision, ...change } = body; Object.assign(found, change, { revision:found.revision + 1 }); }
      if (method === 'DELETE') found.status = 'archived';
      return reply({ ok:true, role:found });
    }
    if (/^users\/[^/]+\/profile$/.test(where)) { data.my = body.access_role_ids; return reply({ ok:true }); }
    return reply({ ok:true });
  });
  await page.goto('https://portal.test/');
  await page.evaluate((dark) => {
    if (dark) document.documentElement.dataset.fmTheme = 'dark';
    document.body.style.cssText = 'margin:0;font-family:sans-serif'; document.getElementById('host').style.cssText = 'height:100vh';
    window.__APP = { userOrgId:'org_test', userId:'user_me' }; window.Portal = { currentUser:{ id:'user_me', permissions:{} }, can:() => true };
  }, dark);
  for (const file of ['portal/theme.css', 'libraries/settings-kit/kit.css']) await page.addStyleTag({ path:at(file) });
  await page.addScriptTag({ path:at('libraries/platform-api/platform-api.js') });
  await page.evaluate(() => {
    // As portal/scripts/core.js has them.
    const org = 'org_test', api = PlatformAPI, say = (name) => dispatchEvent(new CustomEvent(name));
    const changed = (result) => { say('fm:capabilities:updated'); return result; };
    window.ran = [];
    Object.assign(Portal, {
      capabilities:{ load:(options) => api.capabilities.load(org, options).then(changed), current:() => api.capabilities.current(), value:(key, other) => api.capabilities.value?.(key, other) ?? other, update:(values) => api.capabilities.update(org, values).then(changed), resolveDraft:api.capabilities.resolveDraft,
        presets:{ create:(body) => api.capabilities.createPreset(org, body), update:(id, body) => api.capabilities.updatePreset(org, id, body), remove:(id) => api.capabilities.deletePreset(org, id), setSignup:(id) => api.capabilities.setSignupPreset(org, id) } },
      appFlags:{ load:() => api.appFlags.load(org), current:() => api.appFlags.current(), updatePlacements:(placements) => api.appFlags.updatePlacements(org, placements) },
      appCatalog:{ list(){ const state = api.capabilities.current(); return state.effective_by_key['platform.more_apps'] === false ? [] : state.definitions.filter((one) => one.kind === 'app').map((one) => ({ key:one.key, label:one.label, category:one.category, icon:'fa-star', enabled:state.effective_by_key[one.key], setup:one.key === 'apps.crm' ? { mode:'required', status:window.setUp || 'not_started', launchable:true } : { mode:'none' } })); } },
      appSetup:{ run:async (...given) => { window.ran.push(given); } }
    });
    const app = (id, title, more) => ({ id, title, surfaces:['portal_tab'], app:{ id, kind:'portal_tab', ...more } });
    window.FirstMateEmbeddableApps = { listApps:() => [app('portal.crm', 'CRM', { order:1 }), app('portal.phone', 'Phone', { order:2, settingsTabId:'phone' }), app('portal.team', 'Team', { order:3, settingsTabId:'team' }), app('portal.company_settings', 'Settings')], stylesheet:async () => {} };
  });
  await page.addScriptTag({ path:at('libraries/settings-kit/kit.js') });
  await page.addScriptTag({ path:at('libraries/apps/settings/developer.js') });
  await page.evaluate(([section, page]) => { window.handle = FirstMateSettingsKit.app('app_flags').mount(document.getElementById('host'), { orgId:'org_test', section, page }); }, [section, sub]);
  await page.locator('.fmst-view .fmst-row, .fmst-view .fmst-empty').first().waitFor();
  return { page, data, errors, close:() => context.close() };
}

/** What works and why not, as the server's resolveCapabilities answers. */
function solve(values){
  const by = Object.fromEntries(definitions.map((one) => [one.key, one])), effective_by_key = {}, reasons = {};
  const works = (key) => {
    if (key in effective_by_key) return effective_by_key[key];
    const one = by[key], lacks = [one.parent, ...one.requires].filter(Boolean).find((other) => !works(other));
    reasons[key] = lacks ? `requires ${lacks}` : one.stores_value !== false && one.type === 'boolean' && values[key] === false ? 'flag_disabled' : null;
    return effective_by_key[key] = !reasons[key];
  };
  definitions.forEach((one) => works(one.key));
  return { effective_by_key, reasons };
}
