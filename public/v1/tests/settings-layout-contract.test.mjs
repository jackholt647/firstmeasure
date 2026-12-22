import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const publicRoot = path.resolve(import.meta.dirname, '..', '..');
const company = await readFile(path.join(publicRoot, 'libraries/apps/settings/company.js'), 'utf8');
const moneyOverlayEnforcer = await readFile(path.join(publicRoot, 'libraries/apps/settings/money-overlay-enforcer.js'), 'utf8');
const appManifest = await readFile(path.join(publicRoot, 'libraries/apps/firstmate-apps-manifest.js'), 'utf8');
const runtime = await readFile(path.join(publicRoot, 'libraries/settings-pages/firstmate-settings-pages.js'), 'utf8');
const guide = await readFile(path.resolve(publicRoot, '..', 'docs/settings-layout.md'), 'utf8');

const expectedSections = [
  'my_settings', 'notifications', 'company', 'money', 'calls', 'contacts', 'feedback', 'equipment',
  'live_chat', 'comms', 'assistant', 'channels', 'people', 'payroll', 'reports', 'documents',
  'configuration', 'scheduling', 'project_scopes', 'storage', 'sms',
  'domains', 'app_flags', 'pricebook', 'proposals', 'forms', 'lead_import', 'billing', 'app_download', 'offline'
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
  assert.match(company, /#tab_company_settings\{height:100%;min-height:0;overflow:hidden\}/);
  assert.match(company, /\.cs-wrap\{height:100%;min-height:0;display:block;overflow:hidden\}/);
  assert.match(company, /grid-template-areas:'title subtabs' 'sidebar content'/);
  assert.match(company, /\.cs-layout\.no-subtabs \.cs-main\{grid-row:1\/3\}/);
  assert.match(company, /\.cs-sidebar\{position:static;top:auto;height:100%;min-height:0;max-height:none;overflow:hidden/);
  assert.match(company, /\.cs-settings-search\{position:relative;flex:0 0 auto/);
  assert.match(company, /\.cs-tabs\{[^}]+min-height:0;overflow-y:auto/);
  assert.match(company, /\.cs-main>\.cs-card\{background:#fff;border:1px solid #e4e7ec;border-radius:16px/);
  assert.match(company, /\.cs-main>\.cs-card[^}]+overflow-y:auto;overscroll-behavior:contain/);
  assert.match(company, /data-settings-subtabs-slot hidden/);
  assert.match(company, /const syncSettingsSubtabs = \(\) =>/);
  assert.match(company, /proxy\.dataset\.settingsSubtabsProxy = 'true'/);
  assert.match(company, /sourceButtons\[index\]\?\.click\(\)/);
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
  assert.match(runtime, /background:none!important/);
  assert.match(company, /FirstMateSettingsPages\?\.installAutosave\?\.\(panel, \{ source:'company-settings', inputDelay:350 \}\)/);
});

test('Calls and Configuration own the consolidated settings views', () => {
  assert.match(company, /\{ id:'calls',[\s\S]*?title:[^\n]*?['"]Calls['"][\s\S]*?paneId:'csPaneCalls'/);
  assert.match(company, /const configurationViewIds = \['custom_fields', 'terminology', 'projects', 'celebrations', 'insights', 'apps'\]/);
  const appsRenderer = company.slice(
    company.indexOf('function renderConfigurationApps(host)'),
    company.indexOf('function renderConfiguration(options = {})')
  );
  assert.match(appsRenderer, /appCatalog\?\.list\?\.\(\)/);
  assert.match(appsRenderer, /data-configuration-app-search/);
  assert.match(appsRenderer, /source:'configuration-apps'/);
  assert.match(appsRenderer, /navigation\?\.navigate\?\.\(\{ tab:entry\.tabId/);
  assert.match(company, /fixedView:'calls'[\s\S]*?routeSub:'calls'/);
  assert.match(company, /setSubTab\(next, \{ updateRoute:false, settingsView:location\.settingsView \}\)/);
  assert.match(company, /renderConfiguration\(\{ view:button\.dataset\.configurationView \}\);[\s\S]*?writeSettingsRoute\(\{ sub:'configuration'/);
  assert.doesNotMatch(company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '', /id:'(?:crm|custom_fields|terminology|call_workflows)'/);
});

test('Project Scopes owns scope selection, availability, and per-scope automation settings', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '';
  assert.match(catalog, /\{ id:'project_scopes',[\s\S]*?title:[^\n]*?['"]Project Scopes['"][\s\S]*?paneId:'csPaneScopeTemplates'/);
  assert.doesNotMatch(catalog, /id:'(?:automations|scope_templates|scope_flags)'/);
  assert.match(company, /data-scope-add/);
  assert.match(company, /data-library-template/);
  assert.match(company, /data-library-scratch/);
  assert.match(company, /settingsView:'create'/);
  assert.match(company, /data-new-scope-submit/);
  assert.match(company, /based_on_preset/);
  assert.match(company, /Use any template as a base, whether or not you already have a version enabled/);
  assert.match(company, /data-scope-disable/);
  assert.match(company, /Sales Scopes/);
  assert.match(company, /Production Scopes/);
  assert.match(company, /data-scope-advanced/);
  assert.match(company, /data-routing-default/);
  assert.match(company, /data-routing-mode="formula"/);
  assert.match(company, /data-scope-assignment/);
  assert.match(company, /PlatformAPI\.scopes\.saveRouting/);
  assert.match(company, /settingsView:'library'/);
  assert.match(company, /backOrClose\?\.\(\['settingsView'\]/);
  assert.match(company, /\['automations','Automations','fa-bolt'\]/);
  assert.match(company, /FirstMateAutomationsSettings\?\.mount/);
});

test('Forms and Workflows is Templates › Forms, not a Settings category, and Lead Import is its own category (GP-588, GP-728)', () => {
  const catalog = company.match(/const settingsSections = \[([\s\S]*?)\r?\n    \];/)?.[1] || '';
  assert.doesNotMatch(catalog, /\{ id:'forms'/);
  assert.doesNotMatch(company, /async function renderForms\(\)|FirstMateFormsSettings|FirstMateFormsAndWorkflows/);
  // Its old links (a form in them too) open Templates › Forms.
  assert.match(company, /const openFormsTemplatesFor = /);
  assert.match(company, /tab:'documents_studio', sub:null, settingsView:null, settingsEntity:null, studioSection:'forms'/);
  assert.match(company, /openFeedbackAppFor\(location\) \|\| openFormsTemplatesFor\(location\)/);
  assert.match(catalog, /\{ id:'lead_import', allowed:canLeadImport, icon:'fas fa-envelope', term:'leads\.lead_import_view',[^\n]*paneId:'csPaneLeadImport' \}/);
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
  for (const legacySystem of ['crm-subtabs', 'cti-subtabs', 'fb-subtabs', 'lc-subtabs', 'fmcos-tabs', 'cu-subnav', 'wf-subtabs', 'cs-pb-tabs', 'li-subtabs', 'cap-views']) {
    assert.match(company, new RegExp(`\\.${legacySystem.replace('-', '\\-')}`), `${legacySystem} must inherit the shared bubble treatment`);
  }
});

test('Money owns Payments, Payouts, Disputes, Accounts and Manage as canonical nested settings views (GP-76)', () => {
  const label = (text) => `label:\\(globalThis\\.PlatformLanguage\\?\\.text\\("settings","m_[0-9a-f]+","${text}"\\) \\?\\? "${text}"\\)`;
  assert.match(company, /async function renderMoneySettings\(options = \{\}\)/);
  assert.doesNotMatch(company.match(/const settingsSections = \[([\s\S]*?)\n    \];/)?.[1] || '', /id:'payments'/);
  assert.match(company, /FirstMateSettingsPages\?\.subTabs\?\.\(\{/);
  // Accounts and Manage embed Forward; Payouts and Disputes are the shared payments widgets, never a hosted iframe.
  assert.match(company, new RegExp(`HOSTED_MONEY_SETTINGS_VIEWS = Object\\.freeze\\(\\{\\s*accounts:\\{ ${label('Accounts')}, path:'/settings' \\}`));
  assert.doesNotMatch(company.match(/HOSTED_MONEY_SETTINGS_VIEWS = Object\.freeze\(\{([\s\S]*?)\n    \}\);/)?.[1] || '', /disputes:|payouts:/);
  assert.match(company, /const MONEY_WIDGET_VIEWS = \['payouts', 'disputes'\]/);
  assert.match(company, /MONEY_SETTINGS_VIEWS = \['payments', \.\.\.MONEY_WIDGET_VIEWS, \.\.\.Object\.keys\(HOSTED_MONEY_SETTINGS_VIEWS\)\]/);
  assert.match(company, /moneyViewAvailable\(route\.settingsView\) \? route\.settingsView : 'payments'/);
  assert.match(company, /widgets\.mountDisputes\(pane, /);
  assert.match(company, /widgets\.mountPayouts\(pane, /);
  assert.match(company, /data-money-view-pane="payouts" data-settings-autosave="off" hidden/);
  assert.match(company, /data-money-view-pane="disputes" data-settings-autosave="off" hidden/);
  assert.match(company, /FirstMateSettingsPages\.bindSubTabs\(paneMoney, 'money'/);
  // Payments: grouped rows with tips; the sales tax rate sits on the toggle's row.
  assert.match(company, /data-mpay-section="invoices"/);
  assert.match(company, /class="mpay-num" id="paymentDefaultTaxPercent"/);
  assert.doesNotMatch(company, /When disabled, sales tax controls are completely hidden/);
  assert.match(company, /targetPath:viewConfig\.path/);
  assert.match(company, /viewLabel = viewConfig\.label/);
  assert.match(company, /title:`Loading \$\{viewLabel\}…`/);
  assert.match(company, /hostedMoneyLoadingMarkup\(viewLabel\)/);
  assert.match(company, /loadingLabel:viewLabel/);
  assert.match(company, /data-money-portal-frame aria-label="\$\{label\}" allow="clipboard-write; storage-access" scrolling="no"/);
  assert.doesNotMatch(company, /data-money-iframe-blocker="accounts-primary"/);
  assert.doesNotMatch(company, /data-money-iframe-blocker="accounts-secondary"/);
  assert.match(company, /data-money-iframe-blocker="\$\{view\}" aria-hidden="true"/);
  assert.match(company, /\.money-iframe-blocker\{position:absolute;z-index:1;pointer-events:auto;background:#fff;border:0\}/);
  assert.doesNotMatch(company, /\.money-iframe-blocker-disputes/);
  assert.doesNotMatch(company, /hostedMoneyHeader|data-money-portal-refresh/);
  assert.match(company, /mountHostedMoneyFrame\(frame, loginUrl/);
  assert.match(company, /const accountsController = view === 'accounts' \? mountMoneyAccountControls\(frame\) : null/);
  assert.match(company, /data-money-bank-accounts-view hidden/);
  assert.match(company, /data-money-bank-accounts-list/);
  assert.match(company, /data-money-bank-accounts-reload/);
  assert.match(company, /data-money-overlay-item="add-bank-button"/);
  assert.match(company, /data-money-accounts-overview-tab data-money-overlay-item="overview-tab" role="tab" aria-selected="true">Overview<\/button>/);
  assert.match(company, /data-money-accounts-bank-tab data-money-overlay-item="bank-accounts-tab" role="tab" aria-selected="false" tabindex="-1">Bank Accounts<\/button>/);
  assert.match(company, /data-money-accounts-overview/);
  assert.doesNotMatch(company, /data-money-other-dropdown/);
  assert.doesNotMatch(company, /data-money-bank-view-payouts/);
  assert.match(company, /data-money-bank-target-editor data-money-overlay-item="bank-target" aria-hidden="true">Pass-through<\/div>/);
  assert.match(company, /data-money-iframe-click-cover hidden aria-hidden="true"/);
  assert.match(company, /data-money-bank-transition-loading hidden role="status" aria-live="polite"/);
  assert.match(company, /data-money-plaid-loading hidden role="status" aria-live="polite"/);
  assert.match(company, /class="money-plaid-visual-mask" data-money-overlay-item="plaid-visual-mask" aria-hidden="true"/);
  assert.match(company, /class="money-plaid-click-deadzone" data-money-overlay-item="plaid-click-deadzone" aria-hidden="true"/);
  assert.match(company, /data-money-bank-workflow-close data-money-overlay-item="workflow-close" aria-label="Close bank account setup"/);
  assert.match(company, /data-money-bank-workflow-cancel data-money-overlay-item="workflow-cancel">Cancel<\/button>/);
  assert.match(company, /data-money-bank-instant-selector data-money-overlay-item="instant-selector" role="radio" aria-checked="false"><strong>Instant<\/strong><span>Quickly find and securely log into your bank to instantly link your account\.<\/span>/);
  assert.match(company, /data-money-bank-manual-selector data-money-overlay-item="manual-selector" role="radio" aria-checked="false"><strong>Manual<\/strong><span>Enter your bank account and routing number and provide proof of ownership\.<\/span><span class="money-bank-option-note">Typically requires an additional 1-2 business days to verify\.<\/span>/);
  assert.match(company, /data-money-bank-continue data-money-overlay-item="continue-target" disabled>Continue<\/button>/);
  assert.match(company, /data-money-instant-continue-sensor aria-hidden="true"/);
  assert.equal((company.match(/data-money-continue-focus-rail><\/span>/g) || []).length, 4, 'four focus rails should surround Instant Continue');
  assert.match(company, /data-money-bank-manual-page hidden/);
  assert.match(company, /data-money-bank-manual-form/);
  assert.match(company, /data-money-bank-workflow-cover hidden aria-hidden="true"/);
  assert.match(company, /\.money-bank-transition-loading\[hidden\],\.money-plaid-loading\[hidden\]\{display:none!important\}/);
  assert.match(company, /Loading Bank Account…/);
  assert.match(company, /\.money-settings-frame\[data-money-portal="accounts"\]\{--money-account-overview-tab-top:120px;[\s\S]{0,1100}--money-account-bank-tab-top:120px;[\s\S]{0,500}--money-bank-top:120px;[\s\S]{0,250}--money-bank-height:34px/);
  assert.match(company, /--money-bank-close-top:38px;[\s\S]{0,800}--money-bank-continue-height:34px/);
  assert.match(company, /\.money-accounts-overview\{position:absolute;inset:0;z-index:3;pointer-events:none\}/);
  assert.match(company, /\.money-accounts-view-overview\.money-accounts-hosted-bank-opened \.money-accounts-bank-tab\{pointer-events:auto\}/);
  assert.match(company, /\.money-accounts-view-overview \.money-accounts-overview-tab\{pointer-events:none\}/);
  assert.match(company, /\.money-add-bank-button\{position:absolute;top:var\(--money-bank-top\);left:var\(--money-bank-left\);width:var\(--money-bank-width\);height:var\(--money-bank-height\)/);
  assert.match(company, /'overview-iframe':\{ label:'Overview iframe offset', resizable:false/);
  assert.match(company, /'bank-iframe':\{ label:'Bank iframe offset', resizable:false/);
  assert.match(company, /paymentsApi\?\.merchantBoarding\?\.bankAccounts/);
  assert.match(company, /payout_bank_account_id/);
  assert.match(company, /\.money-iframe-click-cover-top\{top:0;left:0;right:0;height:var\(--money-bank-top\)\}/);
  assert.match(company, /\.money-bank-workflow-active \.money-iframe-blocker,\.money-bank-workflow-active \.money-accounts-controls\{display:none!important\}/);
  assert.match(company, /if \(iframeActivationLocked \|\| !portalReady \|\| document\.activeElement !== frame\) return;/);
  assert.match(company, /if \(iframeActivationLocked\) return;/);
  assert.match(company, /const MONEY_IFRAME_ACTIVATION_SETTLE_MS = 350;/);
  assert.match(company, /iframeActivationTimer = window\.setTimeout\([\s\S]{0,1200}\}, MONEY_IFRAME_ACTIVATION_SETTLE_MS\)/);
  assert.match(company, /if \(iframeActivationTimer\) window\.clearTimeout\(iframeActivationTimer\)/);
  assert.match(company, /iframeActivationUnlockTimer = window\.setTimeout\([\s\S]{0,180}\}, 250\)/);
  assert.match(company, /accountsView === 'overview' && !hostedBankAccountsOpened/);
  assert.match(company, /accountsView = 'bank-accounts'/);
  assert.match(company, /inferred hosted Bank Accounts tab activation/);
  assert.match(company, /frame\.__moneyAccountPortalReady\?\.\(\)/);
  assert.match(company, /if \(workflowMode === 'instant'\) beginInstantContinue\(\);\s*else selectInstant\(\)/);
  assert.match(company, /plaidLoadingActive = true/);
  assert.match(company, /Plaid connection revealed/);
  assert.match(company, /plaidLoadingTimer = window\.setTimeout\([\s\S]{0,300}Plaid connection revealed'[\s\S]{0,80}\}, 4000\)/);
  assert.match(company, /\.money-bank-plaid-active iframe\{margin-top:0\}/);
  assert.match(company, /'plaid-visual-mask':\{ label:'Plaid visual mask'/);
  assert.match(company, /'plaid-click-deadzone':\{ label:'Plaid click deadzone'/);
  assert.match(company, /plaidZoneStorageKey = 'fm_money_hosted_plaid_zones_dev_v2'/);
  assert.match(company, /plaidZoneState = \{ visual:\{ top:102,left:516,width:60,height:50 \}, click:\{ top:47,left:466,width:153,height:150 \} \}/);
  assert.match(company, /hostedCoverStorageKey = 'fm_money_hosted_cover_dev_v4'/);
  assert.match(company, /hostedCoverStateVersion = 6/);
  assert.match(company, /defaultHostedCover = \{ top:428, left:51, width:141, height:30 \}/);
  assert.match(company, /Number\.parseFloat\(hostedCover\.style\.width\) \|\| hostedCover\.offsetWidth \|\| defaultHostedCover\.width/);
  assert.match(company, /data-mp-cover-deadzone aria-hidden="true"/);
  assert.match(company, /const syncHostedCoverDeadzone = \(state = readHostedCover\(\)\) => \{/);
  assert.match(company, /const depth = Math\.max\(24, Math\.round\(state\.height \* \.25\)\)/);
  assert.match(company, /hostedCoverDeadzone\.style\.width = `\$\{state\.width \+ depth \* 2\}px`/);
  assert.match(company, /hostedCoverDeadzone\.style\.background = hostedCoverEditEnabled \? 'rgba\(37,99,235,\.24\)' : 'transparent'/);
  assert.equal((company.match(/const coverHidden = bankLinkRevealed && !hostedCoverEditEnabled/g) || []).length, 2);
  assert.match(company, /hostedCover\.dataset\.mpCoverEditing = String\(hostedCoverEditEnabled\)/);
  assert.match(company, /hostedBankLinkStorageKey = 'fm_money_hosted_bank_link_dev_v4'/);
  assert.match(company, /defaultHostedBankLink = \{ top:350, left:42, width:200, height:31 \}/);
  assert.match(company, /data-mp-bank-link-instant[\s\S]{0,900}<polygon points="12 2 20 7 4 7"><\/polygon>[\s\S]{0,80}Link Bank Account/);
  assert.match(company, /Number\.parseFloat\(bankLinkButton\.style\.width\) \|\| bankLinkButton\.offsetWidth \|\| defaultHostedBankLink\.width/);
  assert.match(company, /bankLinkManual\.style\.left = `\$\{box\.left \+ box\.width \+ 12\}px`/);
  assert.match(company, /bankActionsSpacer\.style\.height = `\$\{box\.height \+ 20\}px`/);
  assert.match(company, /data-mp-bank-button-shell="instant"/);
  assert.match(company, /data-mp-bank-button-deadzone="instant-top"/);
  assert.match(company, /const syncBankButtonPresentation = \(name, box\) => \{/);
  assert.match(company, /shell\.style\.top = `\$\{box\.top - 10\}px`/);
  assert.match(company, /shell\.style\.height = `\$\{box\.height \+ 20\}px`/);
  assert.match(company, /zone\.style\.height = '10px'/);
  assert.match(company, /\[data-mp-bank-link-action\]:not\(\[data-mp-bank-link-editing="true"\]\)\{background:transparent!important;border-color:transparent!important;box-shadow:none!important\}/);
  assert.match(company, /title:'Are you sure\?', okLabel:'Skip for Now', cancelLabel:'Go Back'/);
  assert.match(company, /Are you sure you want to skip connecting a bank account for now\?/);
  assert.match(company, /data-mp-hosted-mobile-close aria-label="Close payment setup"/);
  assert.match(company, /HOSTED_MOBILE_DESIGN_WIDTH = 800/);
  assert.match(company, /HOSTED_MOBILE_MIN_HEIGHT = 700/);
  assert.match(company, /HOSTED_MODAL_MIN_VIEWPORT_WIDTH = 828/);
  assert.doesNotMatch(company, /scrollbar-gutter:stable/);
  assert.match(company, /HOSTED_MODAL_MIN_VIEWPORT_HEIGHT = 780/);
  assert.match(company, /zoom = Math\.min\(zoom, viewport\.height \/ HOSTED_MOBILE_MIN_HEIGHT\)/);
  assert.match(company, /hostedScroll\.style\.cssText = `position:relative;flex:0 0 auto;width:\$\{HOSTED_MOBILE_DESIGN_WIDTH\}px;[\s\S]{0,260}zoom:\$\{zoom\}`/);
  assert.match(company, /hostedMobileClose\.addEventListener\('click', \(\) => closeModal\(\)\)/);
  assert.match(company, /window\.visualViewport\?\.addEventListener\?\.\('resize', handleHostedViewportResize\)/);
  assert.match(company, /\.money-plaid-visual-mask\{top:var\(--money-plaid-visual-top\);[\s\S]{0,260}background:#fff;pointer-events:none\}/);
  assert.match(company, /\.money-plaid-click-deadzone\{top:var\(--money-plaid-deadzone-top\);[\s\S]{0,280}background:transparent;pointer-events:auto\}/);
  assert.match(company, /--money-plaid-visual-top:30px;--money-plaid-visual-left:389px;--money-plaid-visual-width:55px;--money-plaid-visual-height:113px/);
  assert.match(company, /--money-plaid-deadzone-top:-18px;--money-plaid-deadzone-left:350px;--money-plaid-deadzone-width:187px;--money-plaid-deadzone-height:177px/);
  assert.match(company, /\.money-accounts-view-bank:not\(\.money-bank-workflow-active\) iframe\{margin-top:var\(--money-bank-iframe-top\);margin-left:var\(--money-bank-iframe-left\)\}/);
  assert.match(company, /transitionLoading\.hidden = false;\s*transitionLoading\.style\.display = 'grid'/);
  assert.match(company, /transitionLoading\.hidden = true;\s*transitionLoading\.style\.display = 'none';\s*workflowReady = true;[\s\S]{0,120}\}, 500\)/);
  assert.match(company, /manualSelector\.focus\(\{ preventScroll:true \}\)/);
  assert.match(company, /window\.confirm\('Are you sure you want to cancel linking this bank account\?'\)/);
  assert.match(company, /renderHostedMoneySettings\('accounts', \{ force:true \}\)/);
  assert.match(company, /fm:money:manual-bank-account-requested/);
  assert.match(company, /\.money-bank-workflow-ready\.money-bank-mode-instant\{--money-workflow-hole-top:var\(--money-bank-continue-top\)/);
  assert.match(company, /\.money-bank-mode-instant \.money-bank-continue\{pointer-events:none\}/);
  assert.match(company, /\.money-bank-workflow-ready\.money-bank-mode-instant \.money-instant-continue-sensor\{display:block\}/);
  assert.match(company, /reclaimParentFocus\(continueButton\)/);
  assert.match(company, /rail\.addEventListener\('pointerenter', primeInstantContinue\)/);
  assert.match(company, /manualPageOpen = true/);
  assert.match(company, /fm:money:manual-bank-account-requested/);
  assert.match(company, /\.money-bank-workflow-cover-right\{top:var\(--money-workflow-hole-top\);left:calc\(var\(--money-workflow-hole-left\) \+ var\(--money-workflow-hole-width\)\);right:0;height:var\(--money-workflow-hole-height\)\}/);
  // GP-118: the old overlay positioning tool (Overlay Dev: drag/resize, opacity, click detector) is retired; dev
  // controls live in the dev console.
  assert.doesNotMatch(company, /data-money-overlay-dev-toolbar|data-money-overlay-dev-shield|data-money-overlay-mode=|data-money-click-detector|money-overlay-layout-mode/);
  assert.doesNotMatch(company, /fm_money_overlay_layout_dev|overlayLayoutStore|--money-overlay-dev-opacity|onDevPointerDown|firstmate-money-overlay-layout\.json/);
  assert.doesNotMatch(moneyOverlayEnforcer, /money-overlay-dev-toolbar|money-overlay-dev-shield|money-overlay-layout-mode/);
  assert.match(company, /not\(\.money-accounts-portal-ready\)[^\n]+visibility:hidden!important/);
  assert.match(company, /frameHost\.classList\.add\('money-accounts-portal-ready'\)/);
  assert.match(company, /\.money-accounts-view-overview>\.money-iframe-blocker\{display:none!important\}/);
  assert.match(company, /if \(which === 'money' && canPayments\) renderMoneySettings\(\)/);
  assert.match(company, /#csPaneMoney\.active\{height:100%;min-height:0\}/);
  assert.match(company, /\.money-settings-frame\{position:relative;overflow:hidden;background:#fff\}/);
  assert.doesNotMatch(company, /#csPaneMoney \.money-settings-frame::before|#csPaneMoney \.money-settings-frame::after/);
  assert.match(company, /\.money-settings-frame iframe\{display:block;width:100%;margin-left:0;margin-top:-60px;height:700px;min-height:700px;max-height:700px;overflow:hidden;border:0;background:#fff;filter:contrast\(1\.03\) hue-rotate\(179deg\) saturate\(1\.8\)\}/);
  assert.match(company, /const MONEY_PORTAL_IDLE_PROMPT_MS = 5 \* 60 \* 1000;/);
  assert.match(company, /const MONEY_PORTAL_SESSION_RENEW_MS = 4 \* 60 \* 1000;/);
  assert.match(company, /let renewalDeadline = Number\(sessionStartedAt\) \+ MONEY_PORTAL_SESSION_RENEW_MS;/);
  assert.match(company, /renewalDeadline = now \+ MONEY_PORTAL_SESSION_RENEW_MS;/);
  assert.match(company, /frame\.addEventListener\('focus', onFrameFocus, true\)/);
  assert.match(company, /document\.addEventListener\('visibilitychange', onVisibilityChange, true\)/);
  assert.match(company, /scheduleHostedMoneySessionRenewal\(view, targetPane, replacementFrame\)/);
  assert.match(company, /const logoutUrl = new URL\('\/auth\/logout', login\.origin\)\.href;/);
  assert.match(company, /resetSession:true,/);
  assert.match(company, /\.cs-main>\.cs-card:has\(#csPaneMoney\.active\)\{width:550px;min-width:550px;max-width:550px;padding:0;overflow:hidden\}/);
  assert.match(company, /settingsContentCard\?\.classList\.toggle\('money-payments-view', selectedView === 'payments'\)/);
  assert.match(company, /\.cs-main>\.cs-card\.money-payments-view:has\(#csPaneMoney\.active\)\{width:100%;min-width:0;max-width:none;padding:18px;overflow-x:hidden;overflow-y:auto\}/);
  assert.match(company, /#csPaneMoney\[data-money-active-view="payments"\][^\n]+height:auto;min-height:0;overflow:visible/);
  assert.match(company, /\.cs-main>\.cs-card:not\(\.money-payments-view\):has\(#csPaneMoney\.active\)\{border-radius:16px;isolation:isolate\}/);
  assert.match(company, /#csPaneMoney \.money-settings-frame\{border:0;border-radius:15px;contain:paint;clip-path:inset\(0 round 15px\)\}/);
  assert.match(company, /#csPaneMoney \.money-settings-frame>\.fm-tab-loading\.is-overlay\{border-radius:15px\}/);
  assert.match(company, /\[Money iframe:\$\{surface\}\] \$\{event\}/);
  assert.match(company, /'assigning authentication navigation'/);
  assert.match(company, /frame\.contentWindow\?\.location\?\.href === 'about:blank'/);
  assert.match(company, /'waiting for authentication to settle'/);
  assert.match(company, /authenticationSettleTimer = window\.setTimeout\([\s\S]*?, 2000\)/);
  assert.match(company, /'assigning destination navigation'/);
  assert.match(company, /'expected final Money page loaded'/);
  assert.match(company, /viewPane\.querySelector\('\[data-money-portal-frame\]'\)\?\.__moneyPortalFrameCleanup\?\.\(\)/);
  assert.match(company, /viewPane\.dataset\.moneySettingsMounted = ''/);
  assert.match(company, /frame\.addEventListener\('error'/);
  assert.match(company, /frame\.addEventListener\('readystatechange'/);
  assert.match(company, /surface:`settings-tab:\$\{view\}`/);
  assert.doesNotMatch(company, /refreshButton|'manual refresh requested'|'manual refresh loaded'/);
  assert.match(company, /dataName:'money-portal-loading'/);
  assert.match(company, /class="fm-tab-loading is-overlay" data-money-portal-loading role="status" aria-live="polite"/);
  assert.match(company, /frame\.style\.visibility = loading \? 'hidden' : 'visible'/);
  assert.match(company, /setPortalLoading\(false\)[\s\S]{0,300}'expected final Money page loaded'/);
  assert.match(company, /frame\.__moneyPortalFrameCleanup\?\.\(\)/);
  assert.match(company, /if \(disposed\) return;/);
  assert.match(company, /route\.sub === 'payments' && tabAllowed\('money'\) \? 'money'/);
});

test('the settings inventory stays checked off with the code contract', () => {
  const checked = [...guide.matchAll(/^- \[x\] /gm)].length;
  assert.equal(checked, expectedSections.length);
  assert.match(guide, /FirstMateSettingsPages\.subTabs\(\)/);
  assert.match(guide, /My Settings.*first and default/);
});

test('Money overlay integrity implementation remains available behind its temporary kill switch', () => {
  const enforcerBundleIndex = appManifest.indexOf("versionedBundle('settings/money-overlay-enforcer.js'");
  const companyBundleIndex = appManifest.indexOf("versionedBundle('settings/company.js'");
  assert.ok(enforcerBundleIndex >= 0, 'Money integrity guard must be bundled');
  assert.ok(enforcerBundleIndex < companyBundleIndex, 'Money integrity guard must load before company settings');
  assert.match(moneyOverlayEnforcer, /const POLL_INTERVAL_MS = 250/);
  assert.match(moneyOverlayEnforcer, /const REQUIRED = Object\.freeze\(\{/);
  assert.match(moneyOverlayEnforcer, /accounts: Object\.freeze\(\[/);
  assert.match(moneyOverlayEnforcer, /disputes: Object\.freeze\(\[/);
  assert.doesNotMatch(moneyOverlayEnforcer, /payouts: Object\.freeze\(\[/);
  assert.match(moneyOverlayEnforcer, /new MutationObserver/);
  assert.match(moneyOverlayEnforcer, /stylesheetSignature\(\) !== expectedStylesheet/);
  assert.match(moneyOverlayEnforcer, /targetedStylesSignature\(\) !== expectedTargetedStyles/);
  assert.match(moneyOverlayEnforcer, /structuralSignature\(root\) !== expectedStructure/);
  assert.match(moneyOverlayEnforcer, /dynamicSignature\(root\) !== expectedDynamic/);
  assert.match(moneyOverlayEnforcer, /computedSignature\(root\) !== expectedComputed/);
  assert.match(moneyOverlayEnforcer, /source\.origin === portalOrigin/);
  assert.match(moneyOverlayEnforcer, /frame\.__moneyPortalFrameCleanup\?\.\(\)/);
  assert.match(moneyOverlayEnforcer, /card\.remove\(\)/);
  assert.match(moneyOverlayEnforcer, /Object\.defineProperty\(window, 'FirstMateMoneyOverlayEnforcer'/);
  assert.match(moneyOverlayEnforcer, /configurable:false/);
  assert.match(company, /const MONEY_OVERLAY_INTEGRITY_ENABLED = false/);
  assert.match(company, /if \(MONEY_OVERLAY_INTEGRITY_ENABLED\) \{\s*integrityGuard = window\.FirstMateMoneyOverlayEnforcer\?\.arm\?\.\(\{/);
  assert.match(company, /integrityGuard = window\.FirstMateMoneyOverlayEnforcer\?\.arm\?\.\(\{/);
  assert.match(company, /if \(!integrityGuard\) \{\s*frame\.__moneyPortalFrameCleanup\?\.\(\);\s*settingsContentCard\?\.remove\(\);\s*return;/);
  assert.match(company, /accountsController\?\.attachIntegrityGuard\?\.\(integrityGuard\)/);
  assert.match(company, /integrityGuard\?\.sync\?\.\(\)/);
  assert.match(company, /integrityGuard\?\.disarm\?\.\(\)/);
});

test('GP-118: a hosted Money view left before its sign-in link arrives draws nothing into the hidden pane', () => {
  const render = company.slice(company.indexOf('async function renderHostedMoneySettings('), company.indexOf('async function setMoneySettingsView('));
  assert.ok(render.length > 1000);
  assert.match(render, /const renderToken = \(targetPane\.__moneyRenderToken \|\| 0\) \+ 1;/);
  assert.match(render, /paneMoney\.dataset\.moneyActiveView !== view/);
  assert.match(render, /await paymentsApi\.merchantPortal\.loginUrl\(orgId\);\s*if \(stale\(\)\) return;/);
  assert.match(render, /\} catch \(error\) \{\s*if \(stale\(\)\) return;/);
  assert.match(render, /finally \{\s*if \(targetPane\.__moneyRenderToken === renderToken\) targetPane\.dataset\.moneySettingsLoading = '';/);
  const setView = company.slice(company.indexOf('async function setMoneySettingsView('), company.indexOf('function renderMoneyWidget('));
  assert.match(setView, /__moneyPortalFrameCleanup\?\.\(\);\s*viewPane\.__moneyRenderToken = \(viewPane\.__moneyRenderToken \|\| 0\) \+ 1;/);
});

test('GP-117: Payments uses the full width in two columns; unfinished setup is one button; the portal is a dev menu', () => {
  assert.match(company, /<div class="mpay-columns"><div data-payment-defaults><\/div><div data-merchant-processing data-settings-autosave="off"><\/div><\/div>/);
  assert.match(company, /\.mpay-columns\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,380px\),1fr\)\)/);
  assert.doesNotMatch(company, /money-payments-view:has\(#csPaneMoney\.active\)\{[^}]*max-width:\d+px/);
  const processing = company.slice(company.indexOf('async function renderMerchantProcessing('), company.indexOf('async function renderDocumentSettings('));
  assert.ok(processing.length > 1000);
  // While setup is unfinished: one button, the rest in a tip that never names the processor.
  const unfinished = processing.slice(processing.indexOf('const setupTip ='), processing.indexOf('// Wizard steps live on'));
  assert.match(unfinished, /data-mp-setup-row/);
  assert.match(unfinished, /"Finish setting up payments"/);
  assert.equal((unfinished.match(/<button /g) || []).length, 1);
  assert.doesNotMatch(unfinished, /Forward|14 days/);
  assert.doesNotMatch(processing, /valid for 14 days|Finish your application on Forward|Manage at Forward|data-mp-express>/);
  // The merchant portal is reached only from the section's development menu.
  const menu = processing.slice(processing.indexOf('const moreMenuHtml ='), processing.indexOf('const openHostedApplication ='));
  assert.match(menu, /if \(!devToolsShown\(\)\) return '';/);
  assert.match(menu, /data-mp-portal-track/);
  assert.match(menu, /data-mp-portal-external/);
  assert.equal((processing.match(/data-mp-portal-track>/g) || []).length, 1);
  assert.match(processing, /const devToolsShown = \(\) => \{[\s\S]{0,200}FirstMateDevConsole\?\.access\?\.\(\)/);
  assert.match(processing, /headingHtml\(moreMenuHtml\(\)\)/);
});
