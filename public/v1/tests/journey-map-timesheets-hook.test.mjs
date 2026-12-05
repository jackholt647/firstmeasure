// The journey map joins Timesheets through its extension hook (docs/architecture/timesheets.md, "Extending"):
// a Map view and a map button per shift, for managers, only while Location Tracking is on with Payroll or Timesheets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const plain = (value) => JSON.parse(JSON.stringify(value));
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../libraries/apps/payroll/journey-map.js');

function load(flags){
  const extensions = [];
  const window = {
    Portal:{ capabilities:{ current:() => ({ effective_by_key:flags }) } },
    FirstMatePayrollTimesheets:{ extend:(extension) => extensions.push(extension) },
    addEventListener(){}
  };
  const document = { readyState:'complete', addEventListener(){}, getElementById(){ return null; }, head:{ appendChild(){} } };
  const context = vm.createContext({ window, document, globalThis:null, navigator:{ language:'en-US' }, console, URL, Intl, Date, Math });
  context.globalThis = context;
  Object.assign(context, window);
  context.window = context;
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  return extensions;
}

test('registers one Map view and a map button per shift through the Timesheets hook', () => {
  const [extension, again] = load({ 'crew.location_tracking':true, 'apps.timesheets':true });
  assert.ok(extension && !again, 'extended exactly once');
  assert.deepEqual(plain(extension.views.map((view) => view.id)), ['map']);
  const view = extension.views[0];
  assert.equal(view.available({ all:true }), true);
  assert.equal(view.available({ all:false }), false, 'not for people who only see their own shifts');
  const [action] = extension.rowActions({ id:'s1' }, { all:true });
  assert.equal(action.id, 'journey-map');
  assert.equal(action.icon, 'fa-route');
  let shown = null;
  action.run({ id:'s1' }, { orgId:'org', showView:(id, params) => { shown = { id, params }; } });
  assert.deepEqual(plain(shown), { id:'map', params:{ shiftId:'s1' } });
  assert.deepEqual(plain(extension.rowActions({ id:'s1' }, { all:false })), []);
});

test('nothing is offered while Location Tracking is off or neither Payroll nor Timesheets is on', () => {
  for (const flags of [{ 'apps.payroll':true }, { 'crew.location_tracking':true }]) {
    const [extension] = load(flags);
    assert.equal(extension.views[0].available({ all:true }), false);
    assert.deepEqual(plain(extension.rowActions({ id:'s1' }, { all:true })), []);
  }
  const [payroll] = load({ 'crew.location_tracking':true, 'apps.payroll':true });
  assert.equal(payroll.views[0].available({ all:true }), true);
});
