// The page's half of location tracking (libraries/assignee-tracking/tracking-client.js, native/firstmate/README.md
// "Location tracking"): it makes the phone's tracker match the server and never tracks in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../../libraries/assignee-tracking/tracking-client.js', import.meta.url), 'utf8');

function element(tag){
  const node = { tag, children:[], dataset:{}, attributes:{}, listeners:{}, parentNode:null, className:'', textContent:'',
    classList:{ set:new Set(), add(c){ this.set.add(c); }, remove(c){ this.set.delete(c); }, toggle(c, on){ on ? this.set.add(c) : this.set.delete(c); }, contains(c){ return this.set.has(c); } },
    appendChild(child){ child.parentNode = node; node.children.push(child); return child; },
    remove(){ if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node); node.parentNode = null; },
    setAttribute(name, value){ node.attributes[name] = value; },
    addEventListener(name, fn){ node.listeners[name] = fn; },
    querySelector(selector){ const cls = selector.slice(1); node.parts ||= {}; return node.parts[cls] ||= element('span'); },
    set innerHTML(value){ node.html = value; }
  };
  return node;
}

const TRACKING = { enabled:true, recording:true, shift:{ id:'time_shift_1' }, upload_url:'/v1/workforce/organizations/org_1/crew/me/location-points',
  user_id:'u1', organization_id:'org_1', sampling:{ moving_interval_s:15, still_interval_s:300 } };

async function fixture({ native = true, tracking = TRACKING, permission = { foreground:'granted', background:'granted', services_enabled:true } } = {}){
  const calls = [], requests = [], listeners = {};
  let state = { recording:false, wanted:false, permission };
  const tracker = {
    available: () => native,
    status: async () => { calls.push(['status']); return state; },
    start: async (payload) => { calls.push(['start', payload]); state = { ...state, recording:true, wanted:true }; return state; },
    stop: async () => { calls.push(['stop']); state = { ...state, recording:false, wanted:false }; return state; },
    requestPermission: async (level) => { calls.push(['requestPermission', level]); state.permission = { ...state.permission, [level]:'granted' }; return state.permission; },
    openSettings: async (target) => { calls.push(['openSettings', target]); return true; }
  };
  const body = element('body'), head = element('head');
  const document = { readyState:'complete', cookie:'fm_platform_session=s; fm_platform_session_csrf=tok%2F1', body, head,
    createElement: element, getElementById: () => null, addEventListener(){}, visibilityState:'visible' };
  const store = new Map();
  const window = {
    __APP:{ userOrgId:'org_1' }, document,
    PhoneFeatures:{ ready:Promise.resolve(native ? { capabilities:['locationTracking'] } : null), isNative: () => native, locationTracking: tracker },
    addEventListener(name, fn){ (listeners[name] ||= []).push(fn); },
    sessionStorage:{ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    crypto:{ randomUUID: () => '12345678-aaaa-bbbb-cccc-1234567890ab' }
  };
  const fetch = async (url, options = {}) => {
    requests.push({ url, options });
    return { ok:true, json: async () => ({ ok:true, tracking }) };
  };
  vm.runInNewContext(source, { window, document, location:{ origin:'https://dev.1m8.ai' }, fetch, URL, console, setTimeout, clearTimeout });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  await settle();
  const fire = async (name, detail) => { for (const fn of listeners[name] || []) fn({ detail }); await settle(); };
  return { calls, requests, body, fire, settle, window, set tracking(value){ tracking = value; } };
}

test('in the app it starts the tracker from the server at page start, without asking for permission', async () => {
  const f = await fixture();
  assert.equal(f.requests[0].url, 'https://dev.1m8.ai/v1/workforce/organizations/org_1/crew/me/location-tracking');
  const start = f.calls.find((c) => c[0] === 'start');
  assert.deepEqual(JSON.parse(JSON.stringify(start[1])), { shiftId:'time_shift_1', orgId:'org_1', userId:'u1', uploadUrl:TRACKING.upload_url, sampling:TRACKING.sampling, csrfCookie:'fm_platform_session_csrf' });
  assert.equal(f.calls.some((c) => c[0] === 'requestPermission'), false);
  assert.equal(f.body.children.length, 1, 'the indicator shows while recording');
});

test('a clock action steers the tracker from its own answer and asks for permission then', async () => {
  const f = await fixture({ tracking:{ ...TRACKING, recording:false, shift:null }, permission:{ foreground:'undetermined', background:'undetermined' } });
  assert.ok(f.calls.some((c) => c[0] === 'stop'));
  assert.equal(f.body.children.length, 0);
  const before = f.requests.length;
  await f.fire('fm:crew:time-updated', { tracking:TRACKING, source:'new_button' });
  assert.equal(f.requests.length, before, 'the answer of the clock action is used, no second read');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'requestPermission').map((c) => c[1]), ['foreground', 'background']);
  assert.ok(f.calls.at(-1)[0] === 'start');
  await f.fire('fm:crew:time-updated', { tracking:{ ...TRACKING, recording:false, shift:null } });
  assert.equal(f.calls.at(-1)[0], 'stop');
  assert.equal(f.body.children.length, 0, 'the indicator goes with the shift');
});

test('the indicator turns into a fix when the phone cannot record in the background', async () => {
  const f = await fixture({ permission:{ foreground:'granted', background:'denied', services_enabled:true } });
  const problem = f.window.FirstMateAssigneeTracking.problem(f.window.FirstMateAssigneeTracking.status());
  assert.match(problem.text, /Allow all the time/);
  const chip = f.body.children[0].children[0];
  assert.ok(chip.classList.contains('is-problem'));
  await chip.listeners.click();
  assert.deepEqual(f.calls.filter((c) => c[0] === 'requestPermission').map((c) => c[1]), ['background']);
});

test('a browser never tracks and reports the web platform once per session after a clock action', async () => {
  const f = await fixture({ native:false });
  assert.equal(f.requests.length, 0, 'no read at page start in a browser');
  await f.fire('fm:crew:time-updated', { tracking:TRACKING });
  await f.fire('fm:crew:time-updated', { tracking:TRACKING });
  assert.equal(f.requests.length, 1);
  const sent = f.requests[0];
  assert.equal(sent.url, 'https://dev.1m8.ai' + TRACKING.upload_url);
  assert.equal(sent.options.headers['X-Platform-CSRF'], 'tok/1');
  const payload = JSON.parse(sent.options.body);
  assert.equal(payload.device.platform, 'web');
  assert.deepEqual(payload.points, []);
  assert.equal(sent.options.headers['Idempotency-Key'], 'fmo1-12345678-aaaa-bbbb-cccc-1234567890ab');
  assert.match(payload.batch_id, /^lb_web_/);
  assert.equal(f.calls.length, 0, 'the native tracker is never touched');
  await f.fire('fm:crew:time-updated', { tracking:{ ...TRACKING, enabled:false } });
  assert.equal(f.requests.length, 1);
});
