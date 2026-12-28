import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Someone asked to approve a pay run is told in the attention feed, once per request, until they decide.
test('a named approver is told that a pay run waits for them', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-approval-notice-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite'), FIRSTMEASURE_DATABASE_MODE: process.env.FIRSTMEASURE_DATABASE_MODE || 'local' });
  const core = await import('../platform/storage.js'), service = await import('../payroll/service.js'), store = await import('../payroll/storage.js');
  const { saveCapabilityValues } = await import('../platform/capabilities.js'), { listAttentionEntries } = await import('../platform/attention.js');
  const { actOnPayrollRun, decideOnPayRun, myPayRunApprovals } = await import('../payroll/operations.js'), { registerPayRunApprovalNotices } = await import('../payroll/approval-notice.js');
  const org = 'org_approval_notice';
  try {
    await core.createOrganization({ id: org, name: 'Approvals' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
    for (const [id, name] of [['dana', 'Dana Diaz'], ['bob', 'Bob Bell'], ['cara', 'Cara Cole']]) await core.upsertDocument(org, 'users', { id: id!, data: { name, email: `${id}@example.com`, status: 'active', worker_classification: 'employee' } });
    registerPayRunApprovalNotices();
    const auth = (userId: string, extra: any = {}): any => ({ orgId: org, userId, role: 'member', user: { id: userId, name: userId === 'dana' ? 'Dana Diaz' : userId }, permissions: userId === 'dana' ? { manage_payroll: true, manage_company_settings: true } : {}, applicationAccess: {},
      accessProfile: {}, appEntitlements: [{ id: 'portal.payroll', allowed: true }], capabilities: { effectiveByKey: { 'apps.payroll': true, 'payroll.pay_runs': true } }, ...extra });
    const told = async (userId: string, extra: any = {}) => (await listAttentionEntries(org, userId, { auth: auth(userId, extra) })).entries.filter((entry) => entry.source === 'payroll_approvals');
    const schedule = await store.createPayrollSchedule(org, { name: 'Weekly', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    await service.recordPayrollLedgerEntries(org, [{ payee: { type: 'organization_user', id: 'bob', name: 'Bob Bell' }, schedule_id: schedule.id, kind: 'commission', state: 'accrued', amount_cents: 552562, worked_at: '2026-12-20T12:00:00.000Z', source_event_id: 'one' } as any]);
    const run = await service.createPayrollBatch(org, { schedule_id: schedule.id, pay_date: '2027-01-01' }, 'dana'), id = String(run.id);
    const ask = (...people: string[]) => actOnPayrollRun(auth('dana'), id, { action: 'submit_approval', approvers: people.map((user_id) => ({ user_id })) });

    await t.test('nobody is told about a draft', async () => assert.deepEqual(await told('bob'), []));
    await t.test('each person asked is told once, with the way to it; whoever asked is not', async () => {
      await ask('bob', 'cara', 'dana');
      const [entry, ...more] = await told('bob');
      assert.equal(more.length, 0);
      assert.deepEqual([entry!.title, entry!.body, entry!.cta_label], ['Pay run Fri, Jan 1 needs your approval', 'Dana Diaz asked you to approve it.', 'Open']);
      assert.doesNotMatch(JSON.stringify(entry), /5,?525/, 'the amount is not on every page');
      assert.deepEqual(entry!.frontend_action, { route: { tab: 'payroll', payrollRun: id, payrollView: null, payrollWhy: null, payrollWhyTab: null } });
      assert.deepEqual(entry!.visible_surfaces, ['topbar', 'notification']);
      assert.equal((await told('cara')).length, 1); assert.deepEqual(await told('dana'), []);
      assert.equal((await told('bob'))[0]!.id, entry!.id, 'the same request keeps its id');
    });
    await t.test('someone without the Payroll app is told what to do instead of being given a link that opens nothing', async () => {
      const [entry] = await told('bob', { appEntitlements: [{ id: 'portal.payroll', allowed: false }] });
      assert.match(entry!.body, /Payroll is not one of your apps/); assert.deepEqual([entry!.frontend_action, entry!.cta_label], [{}, '']);
    });
    await t.test('nothing is said with pay runs off', async () => assert.deepEqual(await told('bob', { capabilities: { effectiveByKey: { 'apps.payroll': true } } }), []));
    await t.test('it is gone for the one who decided and stays for the other; asking again is a new one', async () => {
      const before = (await told('cara'))[0]!.id;
      await decideOnPayRun(auth('bob'), id, { decision: 'approve' });
      assert.deepEqual(await told('bob'), []); assert.equal((await told('cara')).length, 1);
      await decideOnPayRun(auth('cara'), id, { decision: 'reject', note: 'Too much' });
      assert.deepEqual(await told('cara'), []);
      await actOnPayrollRun(auth('dana'), id, { action: 'reopen' }); await ask('cara');
      assert.notEqual((await told('cara'))[0]!.id, before);
    });
    await t.test('a voided run waits for nobody', async () => {
      assert.equal((await myPayRunApprovals(auth('cara'))).count, 1);
      await actOnPayrollRun(auth('dana'), id, { action: 'void' });
      assert.deepEqual(await told('cara'), []); assert.equal((await myPayRunApprovals(auth('cara'))).count, 0);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
