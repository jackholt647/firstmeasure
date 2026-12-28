// The journey map joins Timesheets through its extension hook (docs/architecture/timesheets.md, "Extending"):
// a Map view and a map button per shift, for managers, only while Location Tracking is on with Payroll or Timesheets.
// The hook loads at start; the viewer waits and is loaded through FirstMateEmbeddableApps.need() (docs/architecture/lazy-apps.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const plain = (value) => JSON.parse(JSON.stringify(value));
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../libraries/apps/payroll/journey-map-timesheets.js');

function load(flags, apps){
  const extensions = [];
  const window = {
    ...(apps ? { FirstMateEmbeddableApps:apps } : {}),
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
  return Object.assign(extensions, { context });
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

test('the Map view loads the waiting viewer once it opens, and a view closed first never mounts it', async () => {
  const asked = [], mounted = [];
  const viewer = { mount:(host, options) => { mounted.push(options); return { destroy(){ mounted.push('destroyed'); } }; } };
  const apps = { need:async (name) => { asked.push(name); return viewer; } };
  const [extension] = load({ 'crew.location_tracking':true, 'apps.timesheets':true }, apps);
  const host = { innerHTML:'', querySelector(){ return null; } };
  const handle = extension.views[0].mount(host, { orgId:'org', through:'2000-01-07', person:'u1', params:{ shiftId:'s1' }, shifts:[{ id:'s1', clocked_in_at:'2000-01-08T02:00:00Z', time_zone:'America/New_York' }] });
  assert.match(host.innerHTML, /role="status"/, 'says it is loading');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(asked, ['FirstMateJourneyMap']);
  assert.deepEqual(plain(mounted), [{ orgId:'org', shiftId:'s1', date:'2000-01-07', userId:'u1', timeZone:'America/New_York', canEditColors:true, canManage:true }]);
  handle.destroy();
  assert.equal(mounted.at(-1), 'destroyed');

  const late = [];
  const [other] = load({ 'crew.location_tracking':true, 'apps.payroll':true }, { need:async () => ({ mount:() => { late.push('mounted'); return { destroy(){} }; } }) });
  other.views[0].mount({ innerHTML:'', querySelector(){ return null; } }, { orgId:'org' }).destroy();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(late, [], 'closed before it loaded');
});
