// Portal.util.mayUse tells a caller that the server would refuse a request, so a page does not send it (a field role
// opening a project window used to send eight that answered 403). It mirrors requirePlatformAuth with scoped grants
// (public/v1/platform/auth.ts hasPermission, workforce/department-access.ts canUseScopedPermission) and is read from
// public/portal/scripts/core.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/portal/scripts/core.js'), 'utf8').replace(/\r\n/g, '\n');

function mayUseFor(currentUser){
  const start = source.indexOf('  function mayUse(');
  assert.ok(start >= 0, 'core.js defines mayUse');
  const end = source.indexOf('\n  }\n', start);
  const window = { Portal: { currentUser } };
  return new Function('window', `${source.slice(start, end + 4)}\nreturn mayUse;`)(window);
}

test('before the session is read the answer is not known', () => {
  assert.equal(mayUseFor({})('view_projects'), null);
});

test('an owner or administrator the server does not check grants for may use anything', () => {
  assert.equal(mayUseFor({ accessProfile: {} })('manage_company_settings'), true);
});

test('a field role is refused what it was not granted, and keeps what it was', () => {
  const crew = mayUseFor({ accessProfile: { effective_permissions: { 'crew.projects.view': true, manage_feed: false }, scoped_access_grants: [] } });
  assert.equal(crew('view_projects'), false);
  assert.equal(crew('view_projects|manage_projects|manage_company_settings'), false);
  assert.equal(crew('crew.projects.view'), true);
  assert.equal(crew('manage_feed'), false);
  assert.equal(crew(''), true, 'a route with no permission');
});

test('a branch or department grant counts, as with allowScopedPermission', () => {
  const scoped = mayUseFor({ accessProfile: { effective_permissions: {}, scoped_access_grants: [{ scope: { kind: 'department', id: 'production' }, permissions: { view_projects: true } }] } });
  assert.equal(scoped('view_projects'), true);
  assert.equal(scoped('manage_projects'), false);
});

test('everything ("*") is granted except what an administrator denied', () => {
  const admin = mayUseFor({ accessProfile: { effective_permissions: { '*': true, manage_billing: false } } });
  assert.equal(admin('view_projects'), true);
  assert.equal(admin('manage_billing'), false);
  assert.equal(admin('manage_billing|view_projects'), true, 'any of them');
});
