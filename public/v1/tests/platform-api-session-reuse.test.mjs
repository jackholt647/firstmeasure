import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// GP-448: the session answer is ~180 KB and the portal's boot asked for it three or four times per document (session
// sync, credits read, credits refresh). One read is shared while pending and for a few seconds; a sign-in reads again.
function load(){
  const calls = [];
  const window = { __APP: {} };
  vm.runInNewContext(readFileSync(new URL('../../libraries/platform-api/platform-api.js', import.meta.url), 'utf8'), {
    window, document: { cookie: '', addEventListener(){}, removeEventListener(){}, visibilityState: 'visible' }, location: { hostname: 'dev.1m8.ai', protocol: 'https:', origin: 'https://dev.1m8.ai' },
    FormData, URLSearchParams, URL, console, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push(`${options.method || 'GET'} ${String(url).replace(/^.*\/v1\/platform/, '')}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const body = { ok: true, authenticated: true, membership: { organization_id: 'org_1', permissions: { a: true } }, user: { id: 'u1' } };
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
    }
  });
  return { api: window.PlatformAPI, sessionReads: () => calls.filter((call) => call === 'GET /auth/session').length };
}

test('one session read per document while boot steps ask at once and soon after', async () => {
  const { api, sessionReads } = load();
  const [a, b, c] = await Promise.all([api.auth.me(), api.auth.me(), api.auth.session()]);
  assert.equal(sessionReads(), 1);
  assert.equal(a.membership.organization_id, 'org_1');
  assert.equal(b.user.id, 'u1');
  assert.equal(c.authenticated, true);
  await api.auth.me();
  assert.equal(sessionReads(), 1, 'a read a moment later shares the answer');
  await api.auth.me({ fresh: true });
  assert.equal(sessionReads(), 2, 'fresh reads again');
  await api.auth.login({ email: 'x' });
  await api.auth.me();
  assert.equal(sessionReads(), 3, 'signing in reads the session again');
});
