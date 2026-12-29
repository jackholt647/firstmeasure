import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The People tab's period (payroll/people-pay.ts): what each person earned and was paid between two days.
const ORG = 'org_people_pay';

test('people pay: what was earned and paid in a span of days, each on its own day', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-people-pay-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), store = await import('../payroll/storage.js'), service = await import('../payroll/service.js');
  const { payrollEarnings } = await import('../payroll/earnings.js'), { recordOffCyclePayment } = await import('../payroll/off-cycle.js');
  const { saveCapabilityValues, effectiveCapabilities } = await import('../platform/capabilities.js');
  const { userPublicationContext } = await import('../platform/publication/context.js'), { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  try {
    await core.createOrganization({ id: ORG, name: 'People pay' });
    await saveCapabilityValues(ORG, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true });
    for (const id of ['ana', 'ben', 'cal', 'owner']) await core.upsertDocument(ORG, 'users', { id, data: { name: id, status: 'active', worker_classification: 'employee' } });
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const weekly = await store.createPayrollSchedule(ORG, { name: 'Weekly', timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    await (await import('../payroll/pay-rules.js')).savePayDefault(ORG, { subject: { type: 'organization', id: ORG }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: weekly.id }] }, { userId: 'owner' });
    let source = 0;
    const earn = (id: string, amount_cents: number, day: string, more: any = {}) => store.upsertPayrollLedgerEntry(ORG, { payee: { type: 'organization_user', id, name: id }, schedule_id: weekly.id, currency: 'USD', kind: 'hourly', subgroup: 'hourly', state: 'accrued', amount_cents, worked_at: `${day}T12:00:00.000Z`, eligible_at: `${day}T12:00:00.000Z`, source_event_id: `s${++source}`, ...more } as any);
    await earn('ana', 100000, '2026-06-28');
    await earn('ana', 40000, '2026-07-02');
    // Found in August, about a week in June: June's.
    await earn('ana', 5000, '2026-08-03', { metadata: { pay_rule: { rule_id: 'hourly_time_clock', earned_on: '2026-06-14' } } });
    await earn('ana', 7000, '2026-06-30', { state: 'projected' });
    await earn('ben', 30000, '2026-06-01');
    await earn('ben', -10000, '2026-06-30', { kind: 'clawback', subgroup: 'clawback' });
    await earn('cal', 9000, '2026-07-31');
    // The run of July 3 pays June's work and July 2's.
    await store.savePayrollSettings(ORG, { approval_required: false } as any, 'owner');
    const run: any = await service.createPayrollBatch(ORG, { schedule_id: weekly.id, pay_date: '2026-07-03' }, 'owner');
    await recordOffCyclePayment(ORG, { payee: { type: 'organization_user', id: 'cal' }, kind: 'hourly', amount_cents: 4000, paid_on: '2026-06-20' }, { userId: 'owner' });
    const auth = async () => ({ orgId: ORG, userId: 'owner', role: 'member', permissions: { manage_payroll: true }, applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: await effectiveCapabilities(ORG) }) as any;
    const target = { scope: 'organization' as const, organizationId: ORG };
    const read = async (from?: string, through?: string) => readPublishedData(userPublicationContext(await auth()), { provider: 'payroll', export: 'people_pay', target, args: { ...(from ? { from } : {}), ...(through ? { through } : {}) } });
    const pay = async (from: string, through: string) => { const result: any = await read(from, through); assert.equal(result.status, 'ready', JSON.stringify(result)); return Object.fromEntries(result.value.people.map((row: any) => [row.payee.id, [row.earned_cents, row.paid_cents]])); };

    assert.deepEqual(await pay('2026-06-01', '2026-06-30'), { ana: [105000, 0], ben: [20000, 0], cal: [0, 4000] }, 'a run not paid yet has paid nobody');
    await service.applyPayrollBatchAction(ORG, run.id, { action: 'paid', payment_reference: 'x', actor: { user_id: 'owner', name: 'Owner' } } as any);
    assert.deepEqual(await pay('2026-06-01', '2026-06-30'), { ana: [105000, 0], ben: [20000, 0], cal: [0, 4000] }, 'paid in July is not June\'s');
    assert.deepEqual(await pay('2026-07-01', '2026-07-31'), { ana: [40000, 140000], ben: [0, 20000], cal: [9000, 0] });
    assert.deepEqual(await pay('2026-08-01', '2026-08-31'), {}, 'nobody with nothing in it');
    // Over everything it is what their own pages add up to.
    const all = await pay('2026-01-01', '2026-12-31'), report = await payrollEarnings(ORG, ['ana', 'ben', 'cal'].map((id) => ({ type: 'organization_user' as const, id })), { include_projected: false });
    for (const row of report.earnings as any[]) assert.equal(all[row.subject.id]![1], row.totals.paid_cents, `${row.subject.id} paid`);
    // The assistant's action says the same, with the totals.
    const action: any = await invokeAction(userPublicationContext(await auth(), { mode: 'command' }), { action: 'payroll.peoplePay.read', target }, { from: '2026-07-01', through: '2026-07-31' }, { idempotencyKey: 'a' });
    assert.deepEqual(action.value.totals, [{ currency: 'USD', earned_cents: 49000, paid_cents: 160000 }]);
    // The days are needed, in order.
    for (const [from, through] of [[undefined, undefined], ['2026-07-01', undefined], ['2026-07-31', '2026-07-01'], ['July', '2026-07-31']] as const) {
      const result: any = await read(from, through).catch((error) => ({ status: 'refused', error }));
      assert.notEqual(result.status, 'ready', `${from} to ${through}`);
    }
  } finally {
    await (store as any).closePayrollDatabase?.();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
