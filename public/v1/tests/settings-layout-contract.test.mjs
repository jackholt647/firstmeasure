import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const publicRoot = path.resolve(import.meta.dirname, '..', '..');
const company = await readFile(path.join(publicRoot, 'libraries/apps/settings/company.js'), 'utf8');
const scopes = await readFile(path.join(publicRoot, 'libraries/apps/settings/scopes.js'), 'utf8');
const configuration = await readFile(path.join(publicRoot, 'libraries/apps/settings/configuration.js'), 'utf8');
const financeSettings = await readFile(path.join(publicRoot, 'libraries/apps/finance/settings.js'), 'utf8');
const kitCss = await readFile(path.join(publicRoot, 'libraries/settings-kit/kit.css'), 'utf8');
const appManifest = await readFile(path.join(publicRoot, 'libraries/apps/firstmate-apps-manifest.js'), 'utf8');
const runtime = await readFile(path.join(publicRoot, 'libraries/settings-pages/firstmate-settings-pages.js'), 'utf8');
const guide = await readFile(path.resolve(publicRoot, '..', 'docs/settings-layout.md'), 'utf8');

const expectedSections = [
  'my_settings', 'notifications', 'company', 'money', 'views', 'calls', 'contacts', 'connections', 'equipment', 'comms',
  'assistant', 'api_access', 'channels', 'feed', 'checklists', 'canvassing', 'people', 'payroll', 'reports', 'documents', 'automations',
  'configuration', 'scheduling', 'project_scopes', 'storage', 'sms', 'domains', 'app_flags', 'pricebook', 'materials',
  'lead_import', 'billing', 'app_download', 'offline'
];

test('settings categories are declared once and rendered by the shared shell', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '';
  const ids = [...catalog.matchAll(/\{ id:'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(ids, expectedSections);
  assert.equal(new Set(ids).size, ids.length, 'settings route ids must be unique');
  for (const id of ids) {
    const entry = catalog.match(new RegExp(`\\{ id:'${id}'[^\\n]+`))?.[0] || '';
    for (const field of ['allowed:', 'icon:', 'title:', 'subtitle:', 'tabId:', 'paneId:']) {
      assert.match(entry, new RegExp(field), `${id} must declare ${field}`);
    }
  }
  assert.match(company, /const defaultActiveTab = sectionFor\('my_settings'\)/);
  assert.match(company, /data-settings-title/);
  assert.doesNotMatch(company, /data-settings-subtitle/);
  assert.match(company, /data-settings-section=/);
  assert.match(company, /data-settings-pane=/);
  assert.doesNotMatch(company, /<h2 class="cs-title">Settings<\/h2>/);
  assert.doesNotMatch(company, /headerHtml \+= `<button class="cs-tab/);
  // The list of categories, and the pages of the open one under it, is one rail (settings-kit); the shell only feeds it.
  assert.match(company, /<nav class="cs-tabs"[^>]*data-settings-subtabs-slot/);
  assert.match(company, /FirstMateSettingsKit\.rail\(/);
  assert.match(company, /const syncSettingsSubtabs = \(\) =>/);
  assert.match(company, /new MutationObserver\(scheduleSettingsSubtabsSync\)/);
});

test('the shared settings shell automatically persists legacy button-backed settings', () => {
  assert.match(runtime, /function installAutosave\(root, options = \{\}\)/);
  assert.match(runtime, /button\.dataset\.settingsAutosaveTrigger = 'true'/);
  assert.match(runtime, /root\.addEventListener\('input', onFieldEvent, true\)/);
  assert.match(runtime, /root\.addEventListener\('change', onFieldEvent, true\)/);
  assert.match(runtime, /button\.click\(\)/);
  assert.match(runtime, /data-settings-autosave-trigger="true".*display:none!important/);
  assert.match(runtime, /root\.addEventListener\('click', onActionClick, true\)/);
  assert.match(runtime, /stableButtonSelector\(button\)/);
  assert.match(runtime, /fm-settings-autosave-status/);
  assert.match(runtime, /showStatus\('saving', 'Saving\.\.\.'\)/);
  assert.match(runtime, /showStatus\('saved', 'Saved'\)/);
  assert.match(runtime, /function consumeAutosaveToast\(title, message, ok = true\)/);
  assert.match(company, /FirstMateSettingsPages\?\.installAutosave\?\.\(panel, \{ source:'company-settings', inputDelay:350 \}\)/);
});

test('Configuration, follow-ups and texts are kit pages: none has its own row of tabs or a second screen', () => {
  // Configuration's pages are apps/settings/configuration.js; what each saves is in configuration-settings-browser.test.mjs.
  assert.match(company, /const APP_SETTINGS = new Set\(\[[^\]]*'configuration'/);
  for (const page of ['custom_fields', 'terminology', 'projects', 'extras']) assert.match(configuration, new RegExp(`id:'${page}'`));
  // The old names of pages still open them.
  assert.match(configuration, /old:\{ celebrations:'extras', insights:'extras', misc:'extras' \}/);
  // A company without Communications has two of its pages, the same ones.
  assert.match(company, /commsPage\('calls', paneCalls, 'lists'\)/);
  assert.match(company, /commsPage\('sms', paneSms, 'texts'\)/);
  assert.doesNotMatch(company, /FirstMateCrmSettings|PlatformTerminologyEditor|data-configuration-pane/);
  assert.match(company, /setSubTab\(next, \{ updateRoute:false, settingsView:location\.settingsView \}\)/);
  assert.doesNotMatch(company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '', /id:'(?:crm|custom_fields|terminology|call_workflows)'/);
});

test('Project Scopes owns scope selection, availability, and per-scope automation settings', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '';
  assert.match(catalog, /\{ id:'project_scopes',[\s\S]*?title:[^\n]*?['"]Project Scopes['"][\s\S]*?paneId:'csPaneScopeTemplates'/);
  assert.doesNotMatch(catalog, /id:'(?:scope_templates|scope_flags)'/);
  // Its own entry in the Work list for every company, drawn by a kit app in its own file (GP-788).
  assert.match(catalog, /\{ id:'project_scopes', group:'work'/);
  assert.doesNotMatch(catalog.split('\n').find((line) => line.includes("id:'project_scopes'")), /parent:/);
  assert.match(company, /project_scopes:'settings\/scopes\.js'/);
  assert.doesNotMatch(company, /renderScopeTemplates|renderScopeFlags|paneScopeTemplates/);
  assert.match(scopes, /K\.create\(\{ id:'project_scopes'/);
  for (const page of ['scopes', 'start']) assert.match(scopes, new RegExp(`S\\.define\\(\\{\\s*id:'${page}'`));
  // What older links call its pages (normalizeScopeLocation), and every part a link names.
  assert.match(scopes, /old:\{ editor:'scopes', library:'scopes', create:'scopes', advanced:'start' \}/);
  for (const part of ['boards', 'todos', 'checklists', 'documents', 'events', 'scheduling', 'automations', 'developer']) assert.match(scopes, new RegExp(`\\['${part}', t\\('part_`));
  assert.match(scopes, /api\(\)\.saveRouting\(/);
  assert.match(scopes, /api\(\)\.saveFlags\(/);
});

test('Forms and Workflows is Templates › Forms, not a Settings category, and Lead Import is its own category (GP-588, GP-728)', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\r?\n    \];/)?.[1] || '';
  assert.doesNotMatch(catalog, /\{ id:'forms'/);
  assert.doesNotMatch(company, /async function renderForms\(\)|FirstMateFormsSettings|FirstMateFormsAndWorkflows/);
  // Its old links (a form in them too) open Templates › Forms.
  assert.match(company, /const openFormsTemplatesFor = /);
  assert.match(company, /tab:'documents_studio', sub:null, settingsView:null, settingsEntity:null, studioSection:'forms'/);
  assert.match(company, /openFeedbackAppFor\(location\) \|\| openFormsTemplatesFor\(location\)/);
  assert.match(catalog, /\{ id:'lead_import', group:'work', allowed:canLeadImport, icon:'fas fa-envelope', term:'leads\.lead_import_view',[^\n]*paneId:'csPaneLeadImport' \}/);
  assert.match(company, /const canLeadImport = canCompany && appFlag\('platform', 'lead_import'\) && !!window\.EmailAPI\?\.leadImport;/);
  assert.match(company, /async function renderLeadImport\(\)\{/);
  assert.doesNotMatch(company, /=== 'lead_import'\) (viewState\.activeTab|initialRoute\.sub) = 'forms'/);
  // Old Forms and Leads › Lead Import links open the new category.
  assert.match(company, /normalized\.sub === 'forms' && normalized\.settingsView === 'email'\) \{ normalized\.sub = 'lead_import';/);
});

test('nested settings views have one reusable bubble-tab primitive', () => {
  assert.match(runtime, /function subTabs\(options = \{\}\)/);
  assert.match(runtime, /function bindSubTabs\(root, id, onChange\)/);
  assert.match(runtime, /class="fm-settings-subtabs" role="tablist"/);
  assert.match(runtime, /class="fm-settings-subtab /);
  for (const legacySystem of ['crm-subtabs', 'cti-subtabs', 'fb-subtabs', 'lc-subtabs', 'fmcos-tabs', 'cu-subnav', 'wf-subtabs', 'li-subtabs']) {
    assert.match(company, new RegExp(`\\.${legacySystem.replace('-', '\\-')}`), `${legacySystem} must inherit the shared bubble treatment`);
  }
});

test('the settings inventory stays checked off with the code contract', () => {
  const checked = [...guide.matchAll(/^- \[x\] /gm)].length;
  assert.equal(checked, expectedSections.length);
  assert.match(guide, /FirstMateSettingsPages\.subTabs\(\)/);
});

test('an app is set up on the same pages behind its gear and in Settings (GP-750)', () => {
  assert.match(company, /hostKitSettings\('comms', paneComms, \(\) => window\.Portal\.CommunicationsUI\.settings\(\)/);
  assert.match(company, /hostKitSettings\('money', paneMoney, \(\) => window\.FirstMateFinance\.settings\(\)/);
  assert.match(company, /hostKitSettings\('views', paneViews, .*\/libraries\/apps\/crm\/settings\.js/);
  assert.match(company, /window\.FirstMatePayrollSettings\?\.mount\(host, /);
  // Financials' pages are drawn by Financials alone: no processor's page behind cut-outs, no second set of money screens.
  assert.doesNotMatch(company, /data-money-|money-overlay|merchantPortal|renderPaymentSettings|renderMerchantProcessing/);
  assert.doesNotMatch(appManifest, /money-overlay-enforcer/);
  for (const page of ['online', 'invoices', 'reminders', 'costs', 'accounting']) assert.match(financeSettings, new RegExp(`page\\('${page}', 'fa-`), `${page} is a page of Financials' settings`);
  // A category whose pages are a file of their own is named once, and opened from there on the first draw and on a press.
  const files = company.match(/const KIT_FILES = \{([\s\S]*?)\n    \};/)?.[1] || '';
  for (const [id, file] of [['pricebook', 'settings/pricebook.js'], ['materials', 'materials/settings-pages.js']]) assert.ok(files.includes(`${id}:'${file}'`), `${id} is ${file}`);
  assert.equal(company.match(/if \(KIT_FILES\[(?:which|activeTab)\]\) void openKitFile\(/g)?.length, 2);
  // Links from before open the page that has it now.
  assert.match(company, /payments:\['online', ''\], accounts:\['online', ''\], manage:\['online', 'account'\]/);
  assert.match(company, /workflow === 'money_onboarding'\) void window\.FirstMatePaymentsSetup\?\.open\?\.\(/);
  assert.match(company, /location\.sub === 'payments' && tabAllowed\('money'\) \? 'money'/);
});

test('Developer Settings and People are pages of the settings frame, each in a file of its own (GP-789)', async () => {
  const [developer, people] = await Promise.all(['settings/developer.js', 'people/settings.js'].map((file) => readFile(path.join(publicRoot, 'libraries/apps', file), 'utf8')));
  assert.match(company, /app_flags:'settings\/developer\.js'/);
  assert.match(company, /people:'people\/settings\.js'/);
  // Opened by a link, a category's file is read by the first draw, not only by a press in the list.
  assert.match(company, /if \(KIT_FILES\[activeTab\]\) void openKitFile\(activeTab\);/);
  for (const [old, page] of [['manage_apps', 'apps'], ['app_locations', 'places'], ['permissions', 'sets']]) assert.match(developer, new RegExp(`${old}:'${page}'`), `${old} still opens`);
  assert.match(people, /FirstMateSettingsKit\.create\(\{ id:'people'/);
  assert.doesNotMatch(company, /renderAppFlags|renderManageApps|renderAppLocations|\.cap-/);
});

test('every category is in one of the groups of the one list, whose look is the kit', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '';
  for (const entry of catalog.matchAll(/\{ id:'([^']+)'[^\n]+/g)) assert.match(entry[0], /group:'(?:you|company|apps|work|dev)'/, `${entry[1]} needs its group`);
  for (const part of ['.cs-layout', '.cs-sidebar', '.cs-page-head', '.fmst-rail', '.fmst-rail-pages']) assert.ok(kitCss.includes(`\n${part}{`), `${part} is styled by the kit`);
  assert.doesNotMatch(company, /\.cs-(?:layout|sidebar|page-head)\{/);
});
