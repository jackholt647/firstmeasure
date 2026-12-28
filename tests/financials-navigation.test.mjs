import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// GP-113: Financials' views, its header and how it opens a project or a receipt.
const app = readFileSync(new URL('../public/libraries/apps/financials/app.js', import.meta.url), 'utf8');
const windows = readFileSync(new URL('../public/libraries/window-manager/project-windows.js', import.meta.url), 'utf8');

function groupMembers(){
  const start = app.indexOf("window.AppChrome.registerGroup({id:'financials'");
  assert.ok(start > 0, 'Financials registers its app group');
  const block = app.slice(app.indexOf('members:[', start), app.indexOf('mount:(view,context)', start));
  return [...block.matchAll(/\{id:'([a-z]+)'/g)].map((match) => match[1]);
}

test('Financials views: Reconcile is part of Payouts, and Receipts is a view', () => {
  assert.deepEqual(groupMembers(), ['projects', 'cashflow', 'payouts', 'invoices', 'receipts', 'disputes']);
  assert.match(app, /const legacyView = \(value\) => String\(value \?\? ''\)\.trim\(\) === 'reconcile' \? 'payouts' : value;/, 'old Reconcile links land on Payouts');
});

test('Invoices loads the Invoices app first: its file waits, and Financials itself is loaded at page start', () => {
  const lazy = JSON.parse(readFileSync(new URL('../public/libraries/app-runtime/lazy-files.json', import.meta.url), 'utf8'));
  assert.ok(JSON.stringify(lazy.lazy).includes('libraries/apps/invoices/app.js'), 'the file still waits');
  const body = app.slice(app.indexOf('function mountInvoices(host){'), app.indexOf("state.widget = { view:'invoices'"));
  assert.match(body, /runtime\.prepare\('portal\.invoices'\)/);
});

test('Financials opens a project with navigate, which opens the project window (push only changed the address)', () => {
  const body = app.slice(app.indexOf('function openProject(projectId){'), app.indexOf('function openInvoice('));
  assert.match(body, /navigation\?\.navigate\?\.\(\{ project:projectId, projectTab:'money' \}/);
  assert.doesNotMatch(body, /navigation\?\.push/);
  const receipt = app.slice(app.indexOf('function openReceipt(receiptId){'), app.indexOf('function openSettings('));
  assert.match(receipt, /navigation\?\.navigate\?\.\(\{ project:projectId, projectTab:'money', receipt:receipt\.id \}/);
});

test('a project window carries the receipt to open into its Finances tab', () => {
  assert.match(windows, /PROJECT_SCOPED_ROUTE_KEYS=\[[^\]]*'receipt'[^\]]*\]/);
  assert.match(windows, /if\(params\.moneyView \|\| params\.receipt\)navigation\.applyCurrent/);
});

test('the Financials header has the period controls, filters and its own settings, not the app layout', () => {
  const header = app.slice(app.indexOf('    function headerHtml(){'), app.indexOf('    function projectNames('));
  assert.match(header, /tabs:`\$\{dateControlsHtml\(\)\}\$\{standalone \? '' : window\.AppChrome\.tabs\('financials'/, 'Today and the period sit left of the views');
  assert.match(header, /filterButtonHtml\(\)/);
  assert.match(header, /data-fn-settings/);
  assert.doesNotMatch(header, /data-app-layout-open/);
  assert.doesNotMatch(header, /subtitle:/, 'no date line under the title: the period controls already show it (GP-355)');
});

test('the Financials gear opens the shared settings window, not a dialog of its own or a view over the app (GP-621)', () => {
  const header = app.slice(app.indexOf('    function headerHtml(){'), app.indexOf('    function projectNames('));
  // The desktop gear is the header's plain icon button, like Filters beside it (no fn-btn padding).
  assert.match(header, /<button type="button" class="fn-settings-btn" data-fn-settings aria-label=[^>]*"Financials settings"[^>]*><i class="fas fa-gear"><\/i><\/button>/);
  const open = app.slice(app.indexOf('    function openSettings('), app.indexOf('    function bind(scope = root){'));
  assert.match(open, /window\.AppChrome\.settingsModal\(\{ id:'financials-settings', size:'small',/);
  assert.match(open, /body\.innerHTML = settingsFormHtml\(\);/);
  assert.match(open, /onClose:\(\) => \{ state\.settingsModal = null; \}/);
  assert.doesNotMatch(app, /settingsOpen|data-fn-settings-shade|settingsModalHtml/);
  assert.match(app, /destroy\(\)\{ state\.settingsModal\?\.close\(\);/);
});

test('a project row names the customer or project and its address, never the record id', () => {
  const body = app.slice(app.indexOf('function projectNames(project = {}){'), app.indexOf('function profitabilityHtml('));
  const projectNames = new Function('clean', `${body.slice(0, body.lastIndexOf('}') + 1)}; return projectNames;`)((value) => String(value ?? '').trim());
  assert.deepEqual(projectNames({ id:'project_1', title:'New Project', address:'12 Oak St' }), { primary:'12 Oak St', secondary:'' });
  assert.deepEqual(projectNames({ id:'project_1', title:'New Project', customer_name:'Avery Rivera', address:'12 Oak St' }), { primary:'Avery Rivera', secondary:'12 Oak St' });
  assert.deepEqual(projectNames({ id:'project_1', title:'Smith re-roof', address:'12 Oak St' }), { primary:'Smith re-roof', secondary:'12 Oak St' });
  assert.deepEqual(projectNames({ id:'project_1', title:'12 Oak St', address:'12 Oak St' }), { primary:'12 Oak St', secondary:'' });
});
