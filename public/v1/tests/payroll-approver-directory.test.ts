import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// The approver picker reads payroll.directory: `opens_payroll` says who has the Payroll app, and says the same as each
// person's own access profile, whatever gave them the app or took it away.
test('payroll.directory says which people could open a pay run they are asked to approve', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-approvers-')), postgres = process.env.TEST_POSTGRES_URL || '';
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root }, postgres
    ? { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: postgres, POSTGRES_AUTO_MIGRATE: 'false' } : { FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), access = await import('../workforce/access.js'), { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { payrollDirectory } = await import('../payroll/operations.js'), { getWorkforceDatabase } = await import('../workforce/storage.js'), workforce = await import('../workforce/storage.js');
  const { closePlatformFixtureStores } = await import('./helpers/platform-fixture.js');
  const { initializePublication } = await import('../platform/publication/bootstrap.js'), { readPublishedData } = await import('../platform/publication/providers.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const org = 'org_approvers', show = { 'portal.payroll': { visible: true } }, hide = { 'portal.payroll': { visible: false } };
  try {
    await core.createOrganization({ id: org, name: 'Approvers' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
    const role = async (name: string, app_defaults: any) => String((await access.createAccessRole(org, { name, permissions: {}, app_defaults } as any)).id);
    const [pays, plain, hides] = [await role('Pays', show), await role('Plain', {}), await role('Hides', hide)];
    const person = (id: string, data: any) => core.upsertDocument(org, 'users', { id, data: { name: id, email: `${id}@example.test`, status: 'active', identity_id: `identity_${id}`, ...data } });
    await person('by_role', { access_role_ids: [pays] });
    await person('no_app', { access_role_ids: [plain] });
    await person('two_roles', { access_role_ids: [hides, pays] });
    await person('own_yes', { access_role_ids: [plain], app_access_overrides: show });
    await person('own_no', { access_role_ids: [pays], app_access_overrides: hide });
    await person('legacy_owner', { org_permission_level: 'owner' });
    await person('legacy_member', { role: 'member' });
    await person('no_roles', { access_role_ids: [] });
    await person('by_group', { access_role_ids: [plain] });
    await person('restricted', { access_role_ids: [pays] });
    await person('no_account', { access_role_ids: [pays], identity_id: '' });
    await person('inactive', { access_role_ids: [pays], status: 'inactive' });
    await person('disabled', { access_role_ids: [pays], status: 'disabled' });
    const group = async (id: string, app_defaults: any, user: string) => {
      const made = await workforce.createResourceGroup(org, { id, name: id });
      await getWorkforceDatabase().prepare('UPDATE resource_groups SET attributes_json=? WHERE organization_id=? AND id=?').run(JSON.stringify({ app_defaults }), org, id);
      await workforce.putResourceGroupMember(org, id, user, { expected_revision: made.revision });
    };
    await group('payroll_team', show, 'by_group'); await group('kept_out', { 'portal.payroll': { restricted: true } }, 'restricted');

    const answers = async () => Object.fromEntries((await payrollDirectory(org)).users.map((user: any) => [user.id, user.opens_payroll]));
    const profiles = async (ids: string[]) => Object.fromEntries(await Promise.all(ids.map(async (id) => {
      const entry = (await access.resolveAccessProfile(org, await core.readDocument(org, 'users', id))).app_entitlements_by_id['portal.payroll'];
      return [id, entry?.allowed === true && entry.offered !== true];
    })));
    const signIn = (all: any) => Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)) as Record<string, boolean>;

    await t.test('each person who can sign in, however they got the app', async () => {
      const all = await answers(), known = signIn(all);
      assert.deepEqual(known, { by_role: true, no_app: false, two_roles: true, own_yes: true, own_no: false, legacy_owner: true, legacy_member: false, no_roles: false, by_group: true, restricted: false });
      assert.deepEqual(known, await profiles(Object.keys(known)));
      assert.deepEqual([Object.keys(all).filter((id) => all[id] === undefined).sort(), 'disabled' in all], [['inactive', 'no_account'], false], 'nobody who cannot sign in carries an answer');
    });
    await t.test('the published read carries it, and nothing private', async () => {
      initializePublication();
      const auth: any = { orgId: org, userId: 'by_role', role: 'member', user: { id: 'by_role' }, permissions: { manage_payroll: true }, applicationAccess: {}, capabilities: { effectiveByKey: { 'apps.payroll': true } } };
      const result: any = await readPublishedData(userPublicationContext(auth), { provider: 'payroll', export: 'directory', target: { scope: 'organization', organizationId: org } });
      const row = result.value.users.find((user: any) => user.id === 'by_role');
      assert.equal(result.status, 'ready'); assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'opens_payroll', 'payment_terms', 'worker_classification']);
    });
    await t.test('what belongs to the organization is read once, however many people there are', async () => {
      const db = getWorkforceDatabase() as any, real = db.prepare; let statements = 0;
      const count = async () => { statements = 0; db.prepare = function (...args: any[]) { statements += 1; return real.apply(db, args); }; try { await payrollDirectory(org); } finally { db.prepare = real; } return statements; };
      const few = await count();
      for (let index = 0; index < 60; index += 1) await person(`more_${index}`, { access_role_ids: [index % 2 ? pays : plain] });
      assert.equal(await count(), few);
      const all = await answers(); assert.deepEqual([all.more_0, all.more_1], [false, true]);
    });
    await t.test('the app switched off is nobody\'s', async () => {
      await saveCapabilityValues(org, { 'apps.payroll': false });
      assert.deepEqual([...new Set(Object.values(signIn(await answers())))], [false]);
    });
  } finally { await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
