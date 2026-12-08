// The project Financials Settings view shared by versions A, B and C (GP-607, GP-626): money/settings.js draws every
// setting, writes the branch module money_settings in the Original's shape, and each version opens it in place of its
// own copy while the Original (money/project.js) keeps its dialog. Runs money/settings.js in a stub window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, 'public/libraries/apps/money', file), 'utf8');

function load(){
  const head = { appendChild(){} };
  const window = {
    FirstMatePaymentIntake: {
      recordKinds: [{ id:'check', label:'Check', icon:'fa-money-check' }, { id:'cash', label:'Cash', icon:'fa-money-bill-wave' }],
      recordFields: [{ id:'received_at', label:'Date received' }, { id:'check_number', label:'Check number', kinds:['check'] }]
    }
  };
  const document = { head, getElementById: () => null, createElement: () => ({ set textContent(value){ this.text = value; }, get textContent(){ return this.text; } }) };
  vm.runInNewContext(read('settings.js'), { window, document, setTimeout, clearTimeout });
  return window.FirstMateMoneySettings;
}

const options = () => ({
  settings: { other_key: 1, record_payment: { kept: true, required: {} } },
  categories: [
    { id:'labor', label:'Crew', hidden:false, builtIn:true },
    { id:'other', label:'Other', hidden:true, builtIn:true },
    { id:'custom_dump', label:'Dump <fees>', hidden:false, builtIn:false }
  ],
  receipts: { require_date:true },
  recordRequired: { check:['check_number'] },
  builtInLabel: (id) => ({ labor:'Labor', other:'Other' })[id] || id,
  terms: { expense:'Expense', receipts:'Receipts' },
  canManage: () => true
});

test('the Settings view draws every category, receipt rule and required detail', () => {
  const view = load();
  assert.equal(typeof view.open, 'function');
  const html = view.html(options());
  assert.equal((html.match(/data-fms-cat="/g) || []).length, 3);
  assert.match(html, /Dump &lt;fees&gt;/, 'names are escaped');
  assert.equal((html.match(/data-fms-cat-remove/g) || []).length, 1, 'only a custom category can be removed');
  assert.match(html, /2 offered/);
  assert.match(html, /data-fms-receipt="require_date" checked/);
  assert.match(html, /data-fms-receipt="auto_categorize" checked/, 'suggesting lists is on unless turned off');
  assert.doesNotMatch(html, /data-fms-receipt="require_time" checked/);
  // The desktop grid and the phone chips are the same switches: check number applies to checks only.
  assert.equal((html.match(/data-fms-req="check:check_number" aria-pressed="true"/g) || []).length, 2);
  assert.equal((html.match(/data-fms-req="cash:check_number"/g) || []).length, 0);
  assert.match(html, /data-fms-cat-add/);
});

test('without the permission nothing in the view can be changed', () => {
  const html = load().html({ ...options(), canManage: () => false });
  assert.doesNotMatch(html, /data-fms-cat-add/);
  assert.doesNotMatch(html, /<input type="checkbox" data-fms-receipt="require_date" checked >/);
  assert.match(html, /data-fms-req="check:received_at" aria-pressed="false" disabled/);
});

test('it writes money_settings in the Original\'s shape and keeps the rest of the module', () => {
  const next = load().moduleFrom({ ...options(), categories: [...options().categories, { id:'', label:'Dumpster fees', hidden:false, builtIn:false }, { id:'', label:'  ', builtIn:false }] });
  assert.deepEqual(JSON.parse(JSON.stringify(next)), {
    other_key: 1,
    expense_categories: [
      { id:'labor', label:'Crew' },
      { id:'other', label:'Other', hidden:true },
      { id:'custom_dump', label:'Dump <fees>' },
      { id:'custom_dumpster_fees', label:'Dumpster fees' }
    ],
    receipts: { require_date:true, require_time:false, auto_categorize:true },
    record_payment: { kept:true, required:{ check:['check_number'] } }
  });
});

test('versions A, B and C open the shared view in the shared settings window; the Original keeps its own form', () => {
  for (const file of ['project-a.js', 'project-b.js', 'project-c.js']) {
    const source = read(file);
    assert.match(source, /if \(manageOnly\.includes\(modal\.type\) && !canManageMoney\(\)\) return;\n.*\n\s+if \(modal\.type === 'settings'\) \{ openSettingsWindow\(\); return; \}/, file);
    assert.match(source, /if \(!canManageMoney\(\) \|\| settingsWindow \|\| typeof view\?\.open !== 'function'\) return;/, file);
    assert.match(source, /branchModules\.save\(requestedOrgId, branchId\(\), 'money_settings', next/, file);
    assert.doesNotMatch(source, /settings-save\]|function settingsModalHtml|function receiptSettingRows|function recordRequiredRowsHtml/, file);
  }
  const original = read('project.js');
  assert.doesNotMatch(original, /FirstMateMoneySettings/);
});

test('open() draws the view in AppChrome.settingsModal, small, with the version\'s title', () => {
  const view = load();
  const calls = [];
  const body = { classList:{ add:(name) => calls.push(['class', name]) }, set innerHTML(value){ calls.push(['html', value.length > 0]); }, querySelector:() => null };
  // No AppChrome in this window: nothing opens.
  assert.equal(view.open(options()), null);
  const window = {};
  vm.runInNewContext(read('settings.js'), { window, document:{ head:{ appendChild(){} }, getElementById:() => null, createElement:() => ({}) }, setTimeout, clearTimeout });
  let opened = null;
  window.AppChrome = { settingsModal:(o) => { opened = o; return { close(){} }; } };
  assert.ok(window.FirstMateMoneySettings.open({ ...options(), title:'Finance settings' }));
  assert.equal(opened.id, 'money-settings');
  assert.equal(opened.size, 'small');
  assert.equal(opened.title, 'Finance settings');
  assert.equal(opened.render(body), null, 'mount needs the drawn view');
  assert.deepEqual(calls, [['class', 'fms-host'], ['html', true]]);
});
