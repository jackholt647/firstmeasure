import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Shared reads (docs/architecture/shared-reads.md): identical GETs in the air at once are one request, each caller
// gets its own copy, nothing is kept afterwards, and a combined read (`readTogether`) answers the page's ordinary
// reads from its parts.
const ORIGIN = 'https://dev.1m8.ai';
// The client runs in its own context, so its objects are compared by value (as JSON), not by prototype.
const same = (actual, expected, message) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual ?? null)), JSON.parse(JSON.stringify(expected ?? null)), message);

function load({ respond } = {}){
  const calls = [];
  const gates = [];
  const window = { __APP: {} };
  const answer = (url, options) => {
    const path = String(url).replace(ORIGIN, '');
    const made = respond ? respond(path, options) : null;
    return made || { status: 200, body: { ok: true, path, list: [1, 2, 3] } };
  };
  vm.runInNewContext(readFileSync(new URL('../../libraries/platform-api/platform-api.js', import.meta.url), 'utf8'), {
    window, document: { cookie: 'fm_platform_session_csrf=token', addEventListener(){}, removeEventListener(){}, visibilityState: 'visible' },
    location: { hostname: 'dev.1m8.ai', protocol: 'https:', origin: ORIGIN, href: `${ORIGIN}/portal/` },
    FormData, URLSearchParams, URL, Response, Headers, Request, console, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => {
      const call = { method: options.method || 'GET', path: String(url).replace(ORIGIN, ''), options };
      calls.push(call);
      // Held until the test lets go, so "at the same time" is certain.
      await new Promise((resolve) => { if (window.hold) gates.push(resolve); else setTimeout(resolve, 2); });
      const made = answer(url, options);
      if (made.fail) throw new TypeError('Failed to fetch');
      return new Response(made.bytes ?? made.text ?? JSON.stringify(made.body), { status: made.status, headers: { 'content-type': made.type || 'application/json' } });
    }
  });
  return {
    api: window.PlatformAPI, calls, window,
    sent: (path) => calls.filter((call) => call.path === path).length,
    hold(){ window.hold = true; },
    release(){ window.hold = false; while (gates.length) gates.shift()(); }
  };
}

test('identical reads in the air at once are one request, and each caller owns its copy', async () => {
  const { api, sent } = load();
  const [a, b, c] = await Promise.all([api.request('/organizations/o1/credits'), api.request('/organizations/o1/credits'), api.request('/organizations/o1/credits')]);
  assert.equal(sent('/v1/platform/organizations/o1/credits'), 1);
  same(a, b);
  assert.notEqual(a, b, 'not the same object');
  assert.notEqual(a.list, c.list);
  a.list.push(4); a.mine = true;
  same(b.list, [1, 2, 3], "one caller's changes never reach another");
  assert.equal(c.mine, undefined);
});

test('nothing is kept: a read after the answer asks again', async () => {
  const { api, sent } = load();
  await api.request('/me');
  await api.request('/me');
  assert.equal(sent('/v1/platform/me'), 2);
});

test('reads that differ in URL, query or headers are separate requests', async () => {
  const { api, calls } = load();
  await Promise.all([
    api.request('/organizations/o1/notifications?limit=10'), api.request('/organizations/o1/notifications?limit=20'),
    api.request('/organizations/o1/notifications?limit=10', { headers: { 'X-Branch': 'b2' } }), api.request('/organizations/o2/notifications?limit=10')
  ]);
  assert.equal(calls.length, 4);
});

test('a failure reaches every waiter; an HTTP refusal gives each its own error', async () => {
  const down = load({ respond: () => ({ fail: true }) });
  const failed = await Promise.allSettled([down.api.request('/me'), down.api.request('/me')]);
  assert.equal(down.calls.length, 1);
  same(failed.map((result) => result.status), ['rejected', 'rejected']);
  assert.ok(failed.every((result) => result.reason instanceof TypeError && !result.reason.status), 'the network error itself, as before');

  const refused = load({ respond: () => ({ status: 403, body: { ok: false, error: 'forbidden', message: 'No.' } }) });
  const errors = await Promise.allSettled([refused.api.request('/organizations/o1/slots'), refused.api.request('/organizations/o1/slots')]);
  assert.equal(refused.calls.length, 1);
  same(errors.map((result) => [result.reason.status, result.reason.message, result.reason.data.error]), [[403, 'No.', 'forbidden'], [403, 'No.', 'forbidden']]);
  assert.notEqual(errors[0].reason, errors[1].reason);
  assert.notEqual(errors[0].reason.data, errors[1].reason.data);
  // The failed request is gone with its answer: the next read asks again.
  await refused.api.request('/organizations/o1/slots').catch(() => {});
  assert.equal(refused.calls.length, 2);
});

test('changes are never shared', async () => {
  const { api, calls } = load();
  await Promise.all([api.request('/me/preferences', { method: 'PATCH', body: { a: 1 } }), api.request('/me/preferences', { method: 'PATCH', body: { a: 1 } })]);
  await Promise.all([api.request('/organizations/o1/events', { method: 'POST' }), api.request('/organizations/o1/events', { method: 'POST' })]);
  await Promise.all([api.request('/organizations/o1/x', { method: 'DELETE' }), api.request('/organizations/o1/x', { method: 'DELETE' })]);
  same(calls.map((call) => call.method), ['PATCH', 'PATCH', 'POST', 'POST', 'DELETE', 'DELETE']);
  assert.equal(calls[0].options.headers['X-Platform-CSRF'], 'token', 'a change is sent as it always was');
});

test('a read never shares a request sent before a change this page made', async () => {
  const page = load();
  const { api, sent } = page;
  page.hold();
  const before = api.request('/me/preferences');
  const save = api.request('/me/preferences', { method: 'PATCH', body: { theme: 'dark' } });
  const during = api.request('/me/preferences');
  page.release();
  await Promise.all([before, save, during]);
  assert.equal(sent('/v1/platform/me/preferences'), 3, 'the read made while saving is its own request');
  page.hold();
  const older = api.request('/me');
  const later = api.fetch(`${ORIGIN}/v1/forms/organizations/o1/forms`, { method: 'POST', body: '{}' });
  page.release();
  await later;
  page.hold();
  const after = api.request('/me');
  page.release();
  await Promise.all([older, after]);
  assert.equal(sent('/v1/platform/me'), 2, "a library's own change counts too");
});

test('a request with a signal, a response hook or another fetch option is sent as it is', async () => {
  const { api, calls } = load();
  const abort = new AbortController();
  await Promise.all([api.request('/organizations/o1/commerce', { signal: abort.signal }), api.request('/organizations/o1/commerce', { signal: abort.signal })]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.signal, abort.signal);
  let seen = 0;
  await Promise.all([api.request('/me', { onResponse: () => { seen++; } }), api.request('/me', { onResponse: () => { seen++; } })]);
  assert.equal(calls.length, 4);
  assert.equal(seen, 2);
  await Promise.all([api.request('/me', { keepalive: true }), api.request('/me', { keepalive: true })]);
  assert.equal(calls.length, 6);
});

test('PlatformAPI.fetch shares reads for libraries that send their own requests', async () => {
  const { api, calls } = load({ respond: (path) => (path.includes('missing') ? { status: 404, body: { ok: false, error: 'not_found' } } : null) });
  const init = { method: 'GET', cache: 'no-store', credentials: 'include', headers: { Accept: 'application/json' } };
  const url = `${ORIGIN}/v1/comms/organizations/o1/voice/status`;
  const [a, b] = await Promise.all([api.fetch(url, init), api.fetch(url, { ...init, body: undefined })]);
  assert.equal(calls.length, 1);
  assert.notEqual(a, b);
  assert.equal(a.status, 200); assert.equal(a.ok, true);
  assert.match(a.headers.get('content-type'), /json/);
  same(await a.json(), await b.json());
  const missing = await Promise.all([api.fetch(`${ORIGIN}/v1/comms/missing`, init), api.fetch(`${ORIGIN}/v1/comms/missing`, init)]);
  same(missing.map((response) => [response.status, response.ok]), [[404, false], [404, false]]);
  assert.equal((await missing[1].json()).error, 'not_found');
  // Not this API, not a GET, a credentials mode of its own, a stream: untouched.
  const before = calls.length;
  await Promise.all([api.fetch('https://example.test/v1/x'), api.fetch('https://example.test/v1/x')]);
  await Promise.all([api.fetch(`${ORIGIN}/portal/thing.json`), api.fetch(`${ORIGIN}/portal/thing.json`)]);
  await Promise.all([api.fetch(url, { credentials: 'omit' }), api.fetch(url, { credentials: 'omit' })]);
  await Promise.all([api.fetch(url, { headers: { Accept: 'text/event-stream' } }), api.fetch(url, { headers: { Accept: 'text/event-stream' } })]);
  await Promise.all([api.fetch(url, { method: 'POST', body: '{}' }), api.fetch(url, { method: 'POST', body: '{}' })]);
  assert.equal(calls.length - before, 10);
});

const partsFor = (parts) => (path, options) => {
  if (!path.startsWith('/v1/platform/reads?')) return null;
  const asked = JSON.parse(new URL(path, ORIGIN).searchParams.get('paths'));
  return { status: 200, body: { ok: true, parts: asked.filter((item) => item in parts).map((item) => ({ path: item, type: 'application/json', ...parts[item] })), skipped: [] } };
};

test('a file read with PlatformAPI.fetch arrives byte for byte, for every caller', async () => {
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x0a, 0x25, 0x81, 0xff, 0x00, 0xfe, 0xc3]);
  const { api, sent } = load({ respond: () => ({ status: 200, bytes: pdf, type: 'application/pdf' }) });
  const path = `${ORIGIN}/v1/documents/organizations/org_1/marketing/pieces/p/pdf?format=trim`;
  const answers = await Promise.all([api.fetch(path, { credentials: 'include' }), api.fetch(path, { credentials: 'include' })]);
  for (const answer of answers) {
    assert.equal(answer.headers.get('content-type'), 'application/pdf');
    assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], [...pdf]);
  }
  assert.equal(sent('/v1/documents/organizations/org_1/marketing/pieces/p/pdf?format=trim'), 1);
});

test('a combined read answers the ordinary reads of its paths', async () => {
  const me = '/v1/platform/me', slots = '/v1/platform/organizations/o1/slots', voice = '/v1/comms/organizations/o1/voice/status', flags = '/v1/platform/organizations/o1/app-flags';
  const page = load({ respond: partsFor({
    [me]: { status: 200, body: { ok: true, user: { id: 'u1' } } },
    [slots]: { status: 403, body: { ok: false, error: 'forbidden', message: 'Not yours.' } },
    [voice]: { status: 200, body: { ok: true, channels: ['voice'] } }
  }) });
  const { api, sent, calls } = page;
  page.hold();
  const together = api.readTogether([me, slots, voice, flags, 'https://elsewhere.test/v1/x', '/portal/not-api']);
  const first = api.request('/me'), second = api.request('/me');
  const refused = api.request('/organizations/o1/slots');
  const other = api.request('/organizations/o1/credits');          // not one of the paths: its own request, now
  const mine = api.request('/me', { headers: { 'X-Branch': 'b2' } }); // asked another way: its own request
  const missing = api.request('/organizations/o1/app-flags');       // asked for, but no part comes back
  const viaLibrary = api.fetch(`${ORIGIN}${voice}`, { cache: 'no-store', credentials: 'include', headers: { Accept: 'application/json' } });
  same(calls.map((call) => call.path.split('?')[0]), ['/v1/platform/reads', '/v1/platform/organizations/o1/credits', '/v1/platform/me']);
  page.release();
  assert.equal(await together, 3);
  const [a, b] = await Promise.all([first, second]);
  same(a, { ok: true, user: { id: 'u1' } });
  assert.notEqual(a, b); assert.notEqual(a.user, b.user);
  await assert.rejects(refused, (error) => error.status === 403 && error.message === 'Not yours.' && error.data.error === 'forbidden');
  same(await (await viaLibrary).json(), { ok: true, channels: ['voice'] });
  await other; await mine;
  same(await missing, { ok: true, path: flags, list: [1, 2, 3] });
  assert.equal(sent(flags), 1, 'a path without a part is read the ordinary way');
  assert.equal(sent(me), 1, 'only the read that asked another way');
  assert.equal(sent(slots), 0); assert.equal(sent(voice), 0);
  // The parts were for the readers that waited: the next read asks the server.
  await api.request('/me');
  assert.equal(sent(me), 2);
  const stats = api.bootstrap.stats();
  assert.equal(stats.together, 1); assert.equal(stats.parts, 3); assert.equal(stats.primed, 4); same(stats.unused, []);
});

test('a part nobody waited for answers the next read once, and never after a change', async () => {
  const me = '/v1/platform/me', prefs = '/v1/platform/me/preferences';
  const { api, sent } = load({ respond: partsFor({ [me]: { status: 200, body: { ok: true, n: 1 } }, [prefs]: { status: 200, body: { ok: true, theme: 'light' } } }) });
  assert.equal(await api.readTogether([me, prefs]), 2);
  same(api.bootstrap.stats().unused.map((href) => href.replace(ORIGIN, '')), [me, prefs]);
  same(await api.request('/me'), { ok: true, n: 1 });
  assert.equal(sent(me), 0);
  await api.request('/me');
  assert.equal(sent(me), 1, 'once');
  await api.request('/me/preferences', { method: 'PATCH', body: { theme: 'dark' } });
  same(await api.request('/me/preferences'), { ok: true, path: prefs, list: [1, 2, 3] }, "after a change the server's answer, not the part");
});

test('a combined read that fails, or is overtaken by a change, leaves every read to itself', async () => {
  const me = '/v1/platform/me';
  const down = load({ respond: (path) => (path.startsWith('/v1/platform/reads?') ? { fail: true } : null) });
  down.hold();
  const together = down.api.readTogether([me]);
  const read = down.api.request('/me');
  down.release();
  assert.equal(await together, 0);
  same(await read, { ok: true, path: me, list: [1, 2, 3] });

  const page = load({ respond: partsFor({ [me]: { status: 200, body: { ok: true, stale: true } } }) });
  page.hold();
  const wave = page.api.readTogether([me]);
  const save = page.api.request('/me/preferences', { method: 'PATCH', body: {} });
  const after = page.api.request('/me');
  page.release();
  await Promise.all([wave, save]);
  same(await after, { ok: true, path: me, list: [1, 2, 3] }, 'a read made after a change does not wait for the earlier request');
  same(await page.api.request('/me'), { ok: true, path: me, list: [1, 2, 3] });
  assert.equal(page.sent(me), 2);
});

test('the portal asks for its start-up reads in one request when the page says so', async () => {
  const calls = [];
  const window = { __APP: { portalBootstrap: true, userOrgId: 'org 1', userBranchId: 'b/1' } };
  vm.runInNewContext(readFileSync(new URL('../../libraries/platform-api/platform-api.js', import.meta.url), 'utf8'), {
    window, document: { cookie: '', addEventListener(){}, removeEventListener(){}, visibilityState: 'visible' },
    location: { hostname: 'dev.1m8.ai', protocol: 'https:', origin: ORIGIN, href: `${ORIGIN}/portal/` },
    FormData, URLSearchParams, URL, Response, Headers, Request, console, setTimeout, clearTimeout,
    fetch: async (url) => { calls.push(String(url)); return new Response('{"ok":true,"parts":[]}', { status: 200 }); }
  });
  assert.equal(calls.length, 1);
  const paths = JSON.parse(new URL(calls[0]).searchParams.get('paths'));
  same(paths, window.PlatformAPI.bootstrap.portalPaths('org 1', 'b/1'));
  assert.ok(paths.length <= 40 && paths.includes('/v1/platform/organizations/org%201/branch/b%2F1/terminology'));
  assert.ok(calls[0].length < 6000, 'the request line stays well inside server limits');
});
