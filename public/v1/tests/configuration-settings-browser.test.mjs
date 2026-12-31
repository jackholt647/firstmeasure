import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { terminologyReadResponse } from '../scripts/terminology-snapshot.mjs';

// GP-750: Settings › Configuration (public/libraries/apps/settings/configuration.js, on settings-kit) with the real field,
// quick detail and terminology libraries against branch modules that keep what is saved: a save touches only what was
// changed, one language never writes another, and every page fits a phone.
// CHROME_PATH=... node --test tests/configuration-settings-browser.test.mjs

const PUBLIC = new URL('../../', import.meta.url), read = (file) => readFile(new URL(file, PUBLIC), 'utf8');
const LIBRARIES = ['platform-language/platform-language.js', 'platform-terminology/platform-terminology.js', 'platform-ui/platform-ui.js', 'custom-fields/firstmate-custom-fields.js', 'priority-fields/priority-fields.js', 'settings-kit/kit.js', 'settings-kit/apps.js', 'apps/settings/configuration.js'];
const css = await read('libraries/settings-kit/kit.css') + await read('libraries/settings-kit/apps.css');
let browser;
before(async () => { browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true }); });
after(async () => { await browser?.close(); });

/* Runs in the page: the branch's modules, kept as they are saved. */
function server({ modules }){
  const copy = (value) => JSON.parse(JSON.stringify(value)), saves = window.saves = [], kept = window.kept = copy(modules);
  const missing = () => Object.assign(new Error('Not found'), { status:404 });
  window.__APP = { userOrgId:'org' };
  window.Portal = { can:() => true, util:{ mayUse:() => true, hasPerm:() => true } };
  window.FirstMateEmbeddableApps = { ensureFiles:async () => {}, stylesheet:async () => {} };
  window.FirstMateProjectTrays = { definitions:() => [{ id:'notes', label:'Notes', icon:'fa-note-sticky' }, { id:'details', label:'Details', icon:'fa-circle-info' }] };
  // What the server says on the page's stream when the person's assistant changed something.
  window.heard = []; window.PlatformRealtime = { subscribe:(org, topic, run) => { const one = { topic, run }; window.heard.push(one); return () => window.heard.splice(window.heard.indexOf(one), 1); } };
  window.assistant = (id, change) => { Object.assign(window.kept[id], change); window.heard.forEach((one) => one.run({ topic:'published.configuration' })); };
  window.PlatformAPI = {
    branchModules:{
      get:async (org, branch, id) => { if (!kept[id]) throw missing(); return { data:copy(kept[id]) }; },
      save:async (org, branch, id, data) => { saves.push({ id, data:copy(data) }); kept[id] = copy(data); return { data:copy(data) }; }
    },
    terminologyConfiguration:async () => ({ mappings:copy(kept.variable_mappings || {}) }),
    publication:{
      read:async (org, { provider }) => provider === 'labor-completion' ? { status:'ready', value:{ method:'select_all', revision:4 } } : { status:'ready', value:{} },
      invoke:async (org, action, target, input) => { saves.push({ id:action, data:copy(input) }); return { value:{ method:input.method, revision:5 } }; },
      catalog:async () => ({ providers:[] })
    }
  };
}
const MODULES = {
  custom_fields:{ version:4, fields:[
    { id:'project:gate', entity:'project', path:'gate', key:'gate', label:'Gate code', type:'text', enabled:true, order:0 },
    { id:'project:roof', entity:'project', path:'roof', key:'roof', label:'Roof kind', type:'select', enabled:true, order:1, options:[{ value:'shingle', label:'Shingle' }, { value:'metal', label:'Metal' }] },
    { id:'contact:source', entity:'contact', path:'source', key:'source', label:'Heard from', type:'text', enabled:true, order:2 }
  ] },
  project_configuration:{ title_mode:'all_contacts', default_project_tray:'notes', kept:'as it was' },
  variable_mappings:{ schema_version:1, labels:{ roles:{ closer:'Closer' } }, localized_labels:{ 'es-ES':{ projects:{ project:'Obra' } } } }
};

async function open(section, { width = 1000, height = 860, page:at = '' } = {}){
  const context = await browser.newContext({ viewport:{ width, height }, reducedMotion:'reduce' }), page = await context.newPage(), errors = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://settings.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/config-library/read/terminology_namespace') return route.fulfill({ contentType:'application/json', body:JSON.stringify(terminologyReadResponse()) });
    if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType:'application/json', body:await read(pathname.slice(1)).catch(() => '{}') });
    if (pathname.startsWith('/v1/')) return route.fulfill({ contentType:'application/json', body:'{}' });
    return route.fulfill({ contentType:'text/html', body:`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0;font:14px Arial}#root{height:100vh}${css}</style><div id="root"></div>` });
  });
  await page.goto('https://settings.test/');
  await page.evaluate(server, { modules:MODULES });
  for (const file of LIBRARIES) await page.addScriptTag({ content:await read(`libraries/${file}`) });
  await page.evaluate(([section, at]) => { window.words = 0; window.settings = FirstMateConfigurationSettings.mount(document.querySelector('#root'), { orgId:'org', branchId:'default', section, page:at, onWords:() => { window.words++; } }); }, [section, at]);
  await page.locator('.fmst-view .fmst-card').first().waitFor();
  const saved = async (id, count = 1) => { const all = () => page.evaluate((id) => window.saves.filter((one) => one.id === id).map((one) => one.data), id); for (let i = 0; i < 100 && (await all()).length < count; i++) await page.waitForTimeout(40); const found = await all(); assert.equal(found.length, count, `${id}: ${found.length} saves`); return found.at(-1); };
  const choose = async (at, label) => { await at.click(); await page.locator('.fmst-menu button').filter({ hasText:label }).first().click(); };
  return { page, saved, choose, title:() => page.locator('[data-title]').innerText(), done:async () => { assert.deepEqual(errors, []); await context.close(); } };
}

test('fields are listed by what they are on; one is added, changed and deleted on top of what is stored', async () => {
  const { page, saved, title, done } = await open('custom_fields');
  assert.deepEqual(await page.locator('.fmst-group h3').allInnerTexts(), ['Projects', 'Contacts', 'Users', 'Company']);
  // Somebody else adds a field in the meantime: it is still there after this save.
  await page.evaluate(() => { window.kept.custom_fields.fields.push({ id:'contact:pet', entity:'contact', path:'pet', key:'pet', label:'Dog', type:'text', enabled:true, order:3 }); });
  const add = page.locator('[data-owner=project] [data-adder]');
  await add.locator('input').fill('Color of the door'); await add.locator('button').click();
  const added = await saved('custom_fields'), field = added.fields.find((one) => one.label === 'Color of the door');
  assert.equal(field.entity, 'project'); assert.equal(field.type, 'text'); assert.ok(added.fields.some((one) => one.path === 'pet'));
  await page.locator('[data-path=label]').waitFor();
  assert.equal(await title(), 'Color of the door');
  await page.locator('[data-path=label]').fill('Door'); await page.locator('[data-path=label]').press('Tab');
  const renamed = (await saved('custom_fields', 2)).fields.find((one) => one.path === field.path);
  assert.equal(renamed.label, 'Door', 'a new name keeps the key, so what is filled in stays');
  await page.locator('[data-act=delete]').click();
  await page.locator('[data-act=delete].sure').click();
  assert.equal((await saved('custom_fields', 3)).fields.some((one) => one.path === field.path), false);
  await done();
});

test('a word changes one language only, and an empty one is the usual word again', async () => {
  const { page, saved, done } = await open('terminology');
  await page.locator('[data-find]').fill('project');
  const word = page.locator('[data-found] [data-word="projects.project"] input');
  assert.equal(await word.getAttribute('placeholder'), 'Project');
  await word.fill('Job'); await word.press('Tab');
  const now = await saved('variable_mappings');
  assert.equal(now.localized_labels['en-US'].projects.project, 'Job'); assert.equal(now.localized_labels['es-ES'].projects.project, 'Obra');
  assert.equal(now.labels.roles.closer, 'Closer');
  assert.equal(await page.evaluate(() => PlatformTerminology.get('projects.project')), 'Job', 'the open page says it at once');
  assert.ok(await page.evaluate(() => window.words) > 0, 'Settings redraws its own names');
  await word.fill(''); await word.press('Tab');
  assert.equal((await saved('variable_mappings', 2)).localized_labels['en-US'].projects.project, '');
  assert.equal(await word.getAttribute('placeholder'), 'Project');
  await done();
});

test('projects: the name, what opens beside one and how work is confirmed each save alone', async () => {
  const { page, saved, choose, done } = await open('projects');
  await choose(page.locator('[data-path-of=title_mode] button'), 'Address');
  assert.deepEqual(await saved('project_configuration'), { title_mode:'address', default_project_tray:'notes', celebrations_mode:'on', kept:'as it was' });
  await choose(page.locator('[data-path-of=default_project_tray] button'), 'None');
  assert.equal((await saved('project_configuration', 2)).default_project_tray, 'off');
  await page.locator('[data-seg=method] [data-value=each]').click();
  assert.deepEqual(await saved('labor-completion.settings.save'), { method:'each', expected_revision:4 });
  await done();
});

test('celebrations and insights save to their own places', async () => {
  const { page, saved, done } = await open('extras');
  await page.locator('[data-seg=celebrations_mode] [data-value=small_only]').click();
  assert.equal((await saved('project_configuration')).celebrations_mode, 'small_only');
  await page.locator('[data-path=agent_enabled]').check({ force:true });
  assert.deepEqual(await saved('insights_settings'), { enabled:true, agent_enabled:true });
  await page.locator('[data-path=enabled]').uncheck({ force:true });
  assert.deepEqual(await saved('insights_settings', 2), { enabled:false, agent_enabled:false });
  await done();
});

test('every page fits a phone', async () => {
  for (const [section, at] of [['custom_fields', ''], ['custom_fields', 'project:roof'], ['terminology', ''], ['terminology', 'projects'], ['projects', ''], ['extras', '']]) {
    const { page, done } = await open(section, { width:390, height:844, page:at });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.fmst-view')].every((view) => view.scrollWidth <= view.clientWidth)), true, `${section} ${at}`);
    await done();
  }
});

test('what the assistant changes shows on the open page, never under someone’s hands, and nothing is drawn when nothing differs', async () => {
  const { page, saved, choose, done } = await open('projects');
  const name = page.locator('[data-path-of=title_mode] button');
  await page.evaluate(() => { document.querySelector('.fmst-view').mine = true; window.assistant('project_configuration', {}); });
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => document.querySelector('.fmst-view').mine), true, 'the same answer leaves the page alone');
  await page.evaluate(() => window.assistant('project_configuration', { title_mode:'address' }));
  await page.waitForFunction(() => document.querySelector('[data-path-of=title_mode] button').textContent.includes('Address'));
  // An open menu waits; what the person then chooses is what is saved.
  await name.click(); await page.locator('.fmst-menu').first().waitFor();
  await page.evaluate(() => window.assistant('project_configuration', { title_mode:'manual' }));
  await page.waitForTimeout(900);
  assert.equal(await page.locator('.fmst-menu').count() > 0, true, 'the menu stays open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-path-of=title_mode] button').textContent.includes('Address'));
  await choose(name, 'All contacts');
  assert.equal((await saved('project_configuration')).title_mode, 'all_contacts');
  await page.evaluate(() => window.settings.destroy());
  assert.equal(await page.evaluate(() => window.heard.length), 0);
  await done();
});

test('a word half typed in a search is kept while the assistant changes others', async () => {
  const { page, done } = await open('terminology');
  await page.locator('[data-find]').fill('project'); await page.locator('[data-title]').click();
  await page.evaluate(() => window.assistant('variable_mappings', { labels:{ projects:{ project:'Job' } } }));
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('[data-find]').inputValue(), 'project');
  await done();
});
