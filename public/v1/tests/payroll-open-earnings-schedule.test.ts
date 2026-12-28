import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Earnings posted before anyone chose what pays them (a reimbursement, a commission) go on the schedule once it is
// chosen, so the next pay run pays them and payroll.attention stops listing them. Nothing else moves.
test('choosing a pay schedule settles the earnings that were waiting for one', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-open-earnings-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite'), FIRSTMEASURE_DATABASE_MODE: process.env.FIRSTMEASURE_DATABASE_MODE || 'local' });
  const core = await import('../platform/storage.js'), service = await import('../payroll/service.js'), store = await import('../payroll/storage.js');
  const { saveCapabilityValues } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  const { createPayrollRun } = await import('../payroll/operations.js');
  const org = 'org_open_earnings', target = { scope: 'organization' as const, organizationId: org };
  try {
    await core.createOrganization({ id: org, name: 'Open earnings' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
    for (const id of ['alice', 'ben', 'cara', 'dan']) await core.upsertDocument(org, 'users', { id, data: { name: id, email: `${id}@example.com`, status: 'active', worker_classification: 'employee' } });
    const auth: any = { orgId: org, userId: 'alice', role: 'member', user: { id: 'alice', name: 'Alice' }, permissions: { manage_payroll: true, manage_company_settings: true }, applicationAccess: {},
      capabilities: { effectiveByKey: { 'apps.payroll': true, 'payroll.pay_runs': true } } };
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const command = userPublicationContext(auth, { mode: 'command' });
    let call = 0;
    const act = (action: string, input: unknown) => invokeAction(command, { action, target }, input, { idempotencyKey: `call_${++call}` });
    const attention = async () => ((await readPublishedData(userPublicationContext(auth), { provider: 'payroll', export: 'attention', target })) as any).value.counts;
    const schedule = (name: string) => store.createPayrollSchedule(org, { name, recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    const weekly = await schedule('Weekly'), other = await schedule('Other');
    let source = 0;
    const earn = async (id: string, kind: string, amount: number, extra: any = {}) => (await service.recordPayrollLedgerEntries(org, [{ payee: { type: 'organization_user', id, name: id }, kind, state: 'accrued', amount_cents: amount,
      worked_at: '2026-01-05T12:00:00.000Z', source_event_id: `source_${++source}`, ...extra } as any]))[0]!;
    const read = (entry: any) => store.readPayrollLedgerEntry(org, entry.id);
    const choose = async (id: string, schedule_id: string, earning_kind = '*') => act('payroll.paySetup.save', { payee: { type: 'organization_user', id }, entries: [], schedules: [{ schedule_id, earning_kind, effective_from: '2026-02-01' }] });

    const receipt = await earn('ben', 'reimbursement', 1999, { metadata: { receipt_id: 'r1' } }), commission = await earn('ben', 'commission', 10000);
    const elsewhere = await earn('cara', 'commission', 700), onOther = await earn('ben', 'commission', 300, { schedule_id: other.id }), held = await earn('ben', 'commission', 50, { state: 'projected' });
    const voided = await earn('ben', 'commission', 60); await store.voidPayrollLedgerEntry(org, String(voided.id));

    await t.test('nothing moves while nothing is chosen', async () => {
      await act('payroll.earnings.refresh', {});
      assert.deepEqual(await attention(), { reimbursement: 1, no_schedule: 2 });
    });
    await t.test('a schedule chosen for one kind takes only that kind', async () => {
      await choose('ben', String(weekly.id), 'commission');
      const moved: any = await read(commission), waiting = await read(receipt);
      assert.equal(moved.schedule_id, weekly.id); assert.equal(waiting.schedule_id, '');
      assert.deepEqual([moved.amount_cents, moved.eligible_at, moved.state, moved.revision], [10000, commission.eligible_at, 'accrued', Number(commission.revision) + 1]);
      assert.deepEqual([moved.metadata.pay_schedule, moved.metadata.schedule_snapshot.id], [{ source: 'own', earning_kind: 'commission', effective_from: '2026-02-01' }, weekly.id]);
      assert.deepEqual(await attention(), { reimbursement: 1, no_schedule: 1 });
    });
    await t.test('one chosen for everything takes the reimbursement, and nobody else\'s earnings', async () => {
      await choose('ben', String(weekly.id));
      const moved: any = await read(receipt);
      assert.equal(moved.schedule_id, weekly.id); assert.equal(moved.metadata.receipt_id, 'r1');
      assert.deepEqual(await attention(), { no_schedule: 1 });
      assert.equal((await read(elsewhere)).schedule_id, '');
    });
    await t.test('what was on a schedule, held or void is left as it was', async () => {
      for (const entry of [onOther, held]) { const now = await read(entry); assert.deepEqual([now.schedule_id, now.revision, now.state], [entry.schedule_id, entry.revision, entry.state]); }
      const gone = await read(voided); assert.deepEqual([gone.schedule_id, gone.state], ['', 'void']);
    });
    let run: any;
    await t.test('the next run pays them', async () => {
      const upcoming: any = await service.upcomingPayroll(org), pay_date = upcoming.upcoming.find((row: any) => row.schedule.id === weekly.id).pay_date;
      run = (await createPayrollRun(auth, { schedule_id: weekly.id, pay_date })).batch;
      assert.equal(run.items.length, 1);
      assert.deepEqual(run.items[0].entries.map((entry: any) => entry.id).sort(), [commission.id, receipt.id].sort());
      assert.equal(run.total_cents, 11999);
    });
    await t.test('nothing in a run moves when the choice changes', async () => {
      await choose('ben', String(other.id)); await act('payroll.earnings.refresh', {});
      for (const entry of [commission, receipt]) assert.equal((await read(entry)).schedule_id, weekly.id);
      // Even one the run took that somehow lost its schedule: the write itself refuses it.
      await store.getPayrollDatabase().prepare('UPDATE payroll_ledger_entries SET schedule_id=NULL WHERE id=?').run(String(commission.id));
      assert.equal(await store.putPayrollEntriesOnSchedule(org, [{ id: String(commission.id), schedule_id: String(other.id), metadata: {} }]), 0);
      await store.getPayrollDatabase().prepare('UPDATE payroll_ledger_entries SET schedule_id=? WHERE id=?').run(String(weekly.id), String(commission.id));
    });
    await t.test('a default chosen for everyone settles everyone, and so does a refresh after a choice made another way', async () => {
      await act('payroll.payDefault.save', { subject: { type: 'organization', id: org }, entries: [], schedules: [{ schedule_id: other.id, effective_from: '2026-02-01' }] });
      const moved: any = await read(elsewhere);
      assert.deepEqual([moved.schedule_id, moved.metadata.pay_schedule.source], [other.id, `organization:${org}`]);
      assert.deepEqual(await attention(), {});
      const { savePaySetup } = await import('../payroll/pay-rules.js'), rules = await import('../payroll/pay-rules.js');
      const current = await rules.readPayDefault(org, { type: 'organization', id: org });
      await rules.savePayDefault(org, { subject: current.subject, entries: [], schedules: [], expected_revision: current.revision }, { userId: 'alice' });
      const late = await earn('dan', 'reimbursement', 400);
      assert.equal(late.schedule_id, '');
      await savePaySetup(org, { payee: { type: 'organization_user', id: 'dan' }, entries: [], schedules: [{ schedule_id: weekly.id, effective_from: '2026-02-01' }] }, { userId: 'alice' });
      assert.deepEqual(await attention(), { reimbursement: 1 });
      await act('payroll.earnings.refresh', { payees: [{ type: 'organization_user', id: 'cara' }] });
      assert.equal((await read(late)).schedule_id, '', 'a refresh of one person touches only that person');
      await act('payroll.earnings.refresh', {});
      assert.equal((await read(late)).schedule_id, weekly.id); assert.deepEqual(await attention(), {});
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
