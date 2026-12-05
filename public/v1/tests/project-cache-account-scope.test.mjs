/**
 * One browser may be signed in to several accounts in turn (the account switcher, signup sandbox launches).
 * The browser's project cache and pending report order belong to one organization and one person: another
 * account never reads them, and a cache that does not say whose it is is never used.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const viewer = await readFile(new URL('../../portal/scripts/project_viewer.js', import.meta.url), 'utf8');
const billing = await readFile(new URL('../../libraries/apps/billing/app.js', import.meta.url), 'utf8');
const request = await readFile(new URL('../../libraries/apps/project-request/app.js', import.meta.url), 'utf8');

function browser(local = new Map()) {
  const localStorage = {
    getItem: (key) => (local.has(key) ? local.get(key) : null),
    setItem: (key, value) => local.set(key, String(value)),
    removeItem: (key) => local.delete(key),
    key: (index) => [...local.keys()][index] ?? null,
    get length() { return local.size; }
  };
  return { local, localStorage };
}

function loadStore(shared, app) {
  const context = { window: { Portal: {}, __APP: { ...app }, addEventListener() {} }, localStorage: shared.localStorage, console };
  vm.createContext(context);
  vm.runInContext(viewer, context);
  return { store: context.window.Portal.ProjectStore, window: context.window };
}

const project = (id, address, contactName) => ({
  id, platform_project_id: id, address, title: address,
  contacts: [{ id: `contact_${id}`, name: contactName, email: `${id}@example.test` }]
});

test('a project cached by one account is not offered to another account in the same browser', () => {
  const shared = browser();
  const first = loadStore(shared, { userOrgId: 'org_first', userId: 'user_first' });
  first.store.cache(project('project_first_a', '1 First Street', 'First Customer'));
  first.store.cache(project('project_first_b', '2 First Street', 'Second Customer'));
  assert.deepEqual([...first.store.cachedIds()].sort(), ['project_first_a', 'project_first_b']);

  // A new organization signed in on the same browser (a reload, so the page loads again).
  const second = loadStore(shared, { userOrgId: 'org_second', userId: 'user_second' });
  assert.deepEqual([...second.store.cachedIds()], []);
  assert.equal(second.store.get('project_first_a'), null);
  // Another person in the first organization does not read the first person's cache either.
  const colleague = loadStore(shared, { userOrgId: 'org_first', userId: 'user_colleague' });
  assert.deepEqual([...colleague.store.cachedIds()], []);

  // The first account still finds its own projects when it signs in again.
  const again = loadStore(shared, { userOrgId: 'org_first', userId: 'user_first' });
  assert.equal(again.store.get('project_first_a')?.address, '1 First Street');
});

test('the page reads the cache of the account it is signed in as now, not the one it loaded with', () => {
  const shared = browser();
  const page = loadStore(shared, { userOrgId: 'org_first', userId: 'user_first' });
  page.store.cache(project('project_first_a', '1 First Street', 'First Customer'));
  page.window.__APP = { userOrgId: 'org_second', userId: 'user_second' };
  assert.equal(page.store.get('project_first_a'), null);
  assert.deepEqual([...page.store.cachedIds()], []);
});

test('without a known organization and person nothing is cached or read', () => {
  const shared = browser();
  const anonymous = loadStore(shared, {});
  const returned = anonymous.store.cache(project('project_nobody', '3 Nowhere Road', 'Nobody'));
  assert.equal(returned.address, '3 Nowhere Road');
  assert.equal(shared.local.size, 0);
  assert.equal(anonymous.store.get('project_nobody'), null);
  // An organization alone is not enough: the person decides whose cache it is.
  const orgOnly = loadStore(shared, { userOrgId: 'org_first' });
  orgOnly.store.cache(project('project_org_only', '4 Org Road', 'Org'));
  assert.equal(shared.local.size, 0);
});

test('the old browser-wide cache and a cache filed under another account are never read', () => {
  const legacy = JSON.stringify({ version: 1, projects: { project_old: project('project_old', '5 Old Road', 'Old Customer') }, measurementIndex: {} });
  const shared = browser(new Map([['fm_platform_project_store_v1', legacy]]));
  const page = loadStore(shared, { userOrgId: 'org_second', userId: 'user_second' });
  assert.equal(shared.local.has('fm_platform_project_store_v1'), false, 'the unscoped cache is dropped');
  assert.equal(page.store.get('project_old'), null);
  // A record under this account's key that names another owner is ignored.
  shared.local.set('fm_platform_project_store_v1:org_second:user_second', JSON.stringify({ version: 1, org_id: 'org_first', user_id: 'user_first', projects: { project_old: project('project_old', '5 Old Road', 'Old Customer') }, measurementIndex: {} }));
  assert.equal(page.store.get('project_old'), null);
  assert.deepEqual([...page.store.cachedIds()], []);
});

test('the cache falls back to the email when the session has no platform user id', () => {
  const shared = browser();
  const first = loadStore(shared, { userOrgId: 'org_first', userEmail: 'First@Example.test' });
  first.store.cache(project('project_email', '6 Email Way', 'Email Customer'));
  assert.ok(shared.local.has('fm_platform_project_store_v1:org_first:first@example.test'));
  const other = loadStore(shared, { userOrgId: 'org_first', userEmail: 'other@example.test' });
  assert.equal(other.store.get('project_email'), null);
});

// GP-526: the browser's storage (about 5 MB for the site) filled with this cache, and every other save on the site failed
// (a Stats view switch). Where projects are on the server the browser keeps a bounded copy and drops other accounts'.
test('with projects on the server the browser keeps a bounded copy while the page keeps them all', () => {
  const shared = browser();
  const page = loadStore(shared, { userOrgId: 'org_big', userId: 'user_big' });
  page.window.Portal.platformExpandedAccess = () => true;
  const bulky = 'x'.repeat(20000);
  for (let index = 0; index < 60; index += 1) page.store.cache({ ...project(`project_${index}`, `${index} Long Road`, 'Customer'), notes_blob: bulky });
  const persisted = shared.local.get('fm_platform_project_store_v1:org_big:user_big');
  assert.ok(persisted.length <= 400000, `the browser copy stays bounded (${persisted.length} characters)`);
  assert.ok(persisted.startsWith('{"cache_only":true'), 'the copy says it is only a cache');
  assert.equal(page.store.cachedIds().length, 60, 'the page still has every project');
  assert.equal(page.store.get('project_0')?.address, '0 Long Road');
  const reloaded = loadStore(shared, { userOrgId: 'org_big', userId: 'user_big' });
  const kept = reloaded.store.cachedIds();
  assert.ok(kept.length > 0 && kept.length < 60);
  assert.ok(kept.includes('project_59'), 'the most recently cached project is kept');
});

test('drafts kept only in this browser are never trimmed', () => {
  const shared = browser();
  const page = loadStore(shared, { userOrgId: 'org_drafts', userId: 'user_drafts' });
  const bulky = 'x'.repeat(20000);
  for (let index = 0; index < 30; index += 1) page.store.cache({ ...project(`draft_${index}`, `${index} Draft Lane`, 'Customer'), notes_blob: bulky });
  const reloaded = loadStore(shared, { userOrgId: 'org_drafts', userId: 'user_drafts' });
  assert.equal(reloaded.store.cachedIds().length, 30);
});

test('other accounts\' caches and pre-GP-526 whole-list caches are dropped; other accounts\' drafts are kept', () => {
  const owner = (org, user, extra = {}) => ({ ...extra, version: 1, org_id: org, user_id: user, projects: {}, measurementIndex: {} });
  const shared = browser(new Map([
    ['fm_platform_project_store_v1:org_a:user_a', JSON.stringify(owner('org_a', 'user_a', { cache_only: true }))],
    ['fm_platform_project_store_v1:org_b:user_b', JSON.stringify({ ...owner('org_b', 'user_b'), projects: { p: { blob: 'x'.repeat(1100000) } } })],
    ['fm_platform_project_store_v1:org_c:user_c', JSON.stringify({ ...owner('org_c', 'user_c'), projects: { draft: project('draft', '7 Draft Road', 'Drafty') } })],
    ['fm_platform_project_store_v1:org_me:user_me', JSON.stringify(owner('org_me', 'user_me', { cache_only: true }))],
    ['fm_stats_view', 'view_1']
  ]));
  loadStore(shared, { userOrgId: 'org_me', userId: 'user_me' });
  assert.deepEqual([...shared.local.keys()].sort(), ['fm_platform_project_store_v1:org_c:user_c', 'fm_platform_project_store_v1:org_me:user_me', 'fm_stats_view']);
});

test('a full browser storage never makes caching a project fail', () => {
  const shared = browser(new Map([['fm_platform_project_store_v1:org_other:user_other', JSON.stringify({ cache_only: true, version: 1, org_id: 'org_other', user_id: 'user_other', projects: {}, measurementIndex: {} })]]));
  const page = loadStore(shared, { userOrgId: 'org_full', userId: 'user_full' });
  page.window.Portal.platformExpandedAccess = () => true;
  shared.localStorage.setItem = () => { const error = new Error('exceeded the quota'); error.name = 'QuotaExceededError'; throw error; };
  const cached = page.store.cache(project('project_full', '8 Full Street', 'Full'));
  assert.equal(cached.address, '8 Full Street');
  assert.equal(page.store.get('project_full')?.address, '8 Full Street', 'the page keeps it in memory');
});

test('Stats never lets a refused browser save break a view switch (GP-526)', async () => {
  const stats = await readFile(new URL('../../libraries/apps/stats/app.js', import.meta.url), 'utf8');
  const bare = stats.split('\n').filter((line) => /localStorage\.(setItem|getItem)/.test(line) && !/function (recall|remember)/.test(line));
  assert.deepEqual(bare, [], 'Stats reads and writes the browser\'s storage only through recall/remember');
});

function readPendingFrom(app, stored, memory = null) {
  const start = billing.indexOf('  function readPending(');
  const end = billing.indexOf('\n  function ', start + 1);
  assert.ok(start > 0 && end > start, 'billing readPending is present');
  const local = new Map(stored === undefined ? [] : [['fm_pending_order_v1', JSON.stringify(stored)]]);
  const context = { window: { __APP: app }, localStorage: browser(local).localStorage, PENDING_ORDER_KEY: 'fm_pending_order_v1', pendingInMemory: memory };
  vm.createContext(context);
  vm.runInContext(billing.slice(start, end), context);
  return context.readPending();
}

test('a pending report order is only ever offered to the account that placed it', () => {
  const order = { v: 3, organization_id: 'org_first', user_id: 'user_first', fields: { address: '1 First Street' } };
  assert.equal(readPendingFrom({ userOrgId: 'org_first', userId: 'user_first' }, order)?.fields.address, '1 First Street');
  assert.equal(readPendingFrom({ userOrgId: 'org_second', userId: 'user_second' }, order), null);
  assert.equal(readPendingFrom({ userOrgId: 'org_first', userId: 'user_colleague' }, order), null);
  // An order that does not say whose it is (written before this change) is ignored.
  assert.equal(readPendingFrom({ userOrgId: 'org_first', userId: 'user_first' }, { v: 3, fields: { address: '1 First Street' } }), null);
  assert.equal(readPendingFrom({}, order), null);
  assert.equal(readPendingFrom({ userOrgId: 'org_first', userId: 'user_first' }, undefined), null);
  // The copy billing keeps in memory when storage refuses it (FM-381) is held to the same rule.
  assert.equal(readPendingFrom({ userOrgId: 'org_first', userId: 'user_first' }, undefined, order)?.fields.address, '1 First Street');
  assert.equal(readPendingFrom({ userOrgId: 'org_second', userId: 'user_second' }, undefined, order), null);
});

test('the order form records whose pending order it is', () => {
  const start = request.indexOf('  function capturePendingOrder(');
  const end = request.indexOf('\n  function ', start + 1);
  const body = request.slice(start, end);
  assert.match(body, /organization_id: String\(window\.__APP\?\.userOrgId/);
  assert.match(body, /user_id: String\(window\.__APP\?\.userId/);
});
