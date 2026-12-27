import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// A payment made outside a pay run may name the back pay it settles (off-cycle.ts `entry_id`), so the same back pay is
// never paid twice. Also runs on Postgres: node tests/run-embedded-postgres.mjs tests/payroll-back-pay-payments.test.ts
test('back pay recorded as paid is settled once, and waits again when the payment is removed', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-back-pay-')), postgres = process.env.TEST_POSTGRES_URL || '';
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root }, postgres
    ? { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: postgres, POSTGRES_AUTO_MIGRATE: 'false' } : { FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), service = await import('../payroll/service.js'), store = await import('../payroll/storage.js');
  const { saveCapabilityValues } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  const org = 'org_back_pay', day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  try {
    await core.createOrganization({ id: org, name: 'Back pay', timezone: 'UTC' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.self_service_earnings': true, 'payroll.pay_runs': true, 'platform.money': true });
    for (const [id, name, branch] of [['alice', 'Alice', 'default'], ['kevin', 'Kevin', 'default'], ['nora', 'Nora', 'north']]) await core.upsertDocument(org, 'users', { id: id!, data: { name, email: `${id}@example.com`, status: 'active', worker_classification: 'employee', branch_id: branch } });
    const caps = { effectiveByKey: { 'apps.payroll': true, 'payroll.self_service_earnings': true, 'payroll.pay_runs': true } };
    const auth = (extra: Record<string, unknown> = {}): any => ({ orgId: org, userId: 'alice', role: 'member', user: { id: 'alice', name: 'Alice' }, permissions: { manage_payroll: true, manage_company_settings: true }, applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: caps, ...extra });
    const ctx = userPublicationContext(auth()), command = userPublicationContext(auth(), { mode: 'command' }), target = { scope: 'organization' as const, organizationId: org };
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const weekly = await store.createPayrollSchedule(org, { name: 'Weekly', timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: new Date(`${day(3)}T12:00:00Z`).getUTCDay() } } as any), monthly = await store.createPayrollSchedule(org, { name: 'Monthly', timezone: 'UTC', currency: 'CAD', recurrence: { frequency: 'monthly', day_of_month: 15 } } as any);
    await (await import('../payroll/pay-rules.js')).savePayDefault(org, { subject: { type: 'organization', id: org }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: weekly.id }] }, { userId: 'alice' });

    let source = 0, key = 0;
    const kevin = { type: 'organization_user', id: 'kevin' };
    const correction = async (amount: number, more: any = {}, metadata: any = { source: 'pay_rule', pay_rule: { rule_id: 'hours' }, back_pay: true, off_cycle_requested: true }) => (await service.recordPayrollLedgerEntries(org, [{ payee: { ...kevin, name: 'Kevin' }, schedule_id: weekly.id, kind: 'hourly', state: 'accrued', amount_cents: amount, currency: 'USD', worked_at: `${day(-2)}T12:00:00.000Z`, source_event_id: `correction-${++source}`, metadata, ...more } as any]))[0]! as any;
    const pay = async (entry: any, more: any = {}, options: any = {}) => (await invokeAction(options.by || command, { action: 'payroll.offCycle.record', target }, { payee: kevin, kind: 'hourly', amount_cents: entry?.amount_cents ?? 100, paid_on: day(-1), ...(entry ? { entry_id: entry.id } : {}), ...more }, { idempotencyKey: options.key || `pay-${++key}` })).value as any;
    const remove = (id: string) => invokeAction(command, { action: 'payroll.offCycle.remove', target: { ...target, id } }, {}, { idempotencyKey: `remove-${++key}` });
    const read = async (name: string, args?: any) => { const result: any = await readPublishedData(ctx, { provider: 'payroll', export: name, target, ...(args ? { args } : {}) }); assert.equal(result.status, 'ready', JSON.stringify(result)); return result.value; };
    /** What both lists say is waiting. */
    const waiting = async () => {
      const review = (await read('pay_review')).off_cycle.map((entry: any) => entry.id).sort(), attention = (await read('attention', { kind: 'back_pay' })).items.map((entry: any) => entry.ref.id).sort();
      assert.deepEqual(attention, review); return review;
    };

    const eighty = await correction(8000), fortyFive = await correction(4500, { schedule_id: monthly.id, currency: 'CAD' });
    await t.test('a payment that names it takes it off both lists; removing the payment brings it back', async () => {
      assert.deepEqual(await waiting(), [eighty.id, fortyFive.id].sort());
      const payment = await pay(eighty, { reference: 'Check 9' });
      assert.deepEqual([payment.entry_id, payment.schedule_id, payment.amount_cents, payment.status], [eighty.id, weekly.id, 8000, 'waiting']);
      assert.deepEqual(await waiting(), [fortyFive.id]);
      await remove(payment.id);
      assert.deepEqual(await waiting(), [eighty.id, fortyFive.id].sort());
      // Recorded again after that, on the schedule and in the currency of the correction, not those of today's default.
      const other = await pay(fortyFive);
      assert.deepEqual([other.schedule_id, other.currency], [monthly.id, 'CAD']);
      assert.deepEqual(await waiting(), [eighty.id]);
      assert.equal((await read('off_cycle_payments')).find((row: any) => row.id === other.id).entry_id, fortyFive.id);
    });

    await t.test('a second payment for it is refused, two at the same moment too; a retry is the first one', async () => {
      const both = await Promise.allSettled([pay(eighty), pay(eighty)]);
      assert.deepEqual(both.map((entry) => entry.status).sort(), ['fulfilled', 'rejected']);
      await assert.rejects(pay(eighty), /already recorded as paid/);
      assert.equal((await read('off_cycle_payments')).filter((row: any) => row.entry_id === eighty.id).length, 1);
      const third = await correction(1200), first = await pay(third, {}, { key: 'same-tap' }), again = await pay(third, {}, { key: 'same-tap' });
      assert.equal(again.id, first.id);
    });

    await t.test('only open back pay of that person, whole, of its kind and inside the caller\'s branches', async () => {
      const entry = await correction(3000), nora = await correction(2500, { payee: { type: 'organization_user', id: 'nora', name: 'Nora' } });
      await assert.rejects(pay(entry, { amount_cents: 2000 }), /30\.00 USD.*exactly that amount/);
      await assert.rejects(pay(entry, { amount_cents: 4000 }), /exactly that amount/);
      await assert.rejects(pay(entry, { kind: 'commission' }), /not this person's/);
      await assert.rejects(pay(nora), /not this person's/);
      await assert.rejects(pay(null, { entry_id: 'pay_entry_unknown' }), /not this person's/);
      const plain = await correction(900, {}, {}); await assert.rejects(pay(plain), /not this person's/, 'an ordinary earning is paid by a run');
      const structure: any = { default_branch_id: 'default', regions: [], departments: [], branches: [{ id: 'default', name: 'Main', status: 'active', region_id: '' }, { id: 'north', name: 'North', status: 'active', region_id: '' }], users: [{ id: 'alice', branch_ids: ['default'] }, { id: 'kevin', branch_ids: ['default'] }, { id: 'nora', branch_ids: ['north'] }], resource_groups: [], connections: [] };
      const mainOnly = userPublicationContext(auth({ permissions: { manage_payroll: true }, organizationStructure: structure, user: { id: 'alice', name: 'Alice', branch_id: 'default' }, capabilities: { effectiveByKey: { ...caps.effectiveByKey, 'platform.multiple_branches': true } } }), { mode: 'command' });
      await assert.rejects(pay(nora, { payee: { type: 'organization_user', id: 'nora' } }, { by: mainOnly }), /branch/i);
      const elsewhere = await core.createOrganization({ id: 'org_elsewhere', name: 'Other' }); assert.ok(elsewhere);
      const foreign = (await service.recordPayrollLedgerEntries('org_elsewhere', [{ payee: { ...kevin, name: 'Kevin' }, schedule_id: (await store.createPayrollSchedule('org_elsewhere', { name: 'W', recurrence: { frequency: 'weekly', weekday: 5 } } as any)).id, kind: 'hourly', state: 'accrued', amount_cents: 500, currency: 'USD', worked_at: `${day(-2)}T12:00:00.000Z`, source_event_id: 'x', metadata: { source: 'pay_rule', off_cycle_requested: true } } as any]))[0]! as any;
      await assert.rejects(pay(foreign), /not this person's/, 'another organization');
      assert.ok((await waiting()).includes(entry.id), 'a refused payment settles nothing');
      const run: any = await service.createPayrollBatch(org, { schedule_id: weekly.id, pay_date: day(1), run_type: 'off_cycle', reason: 'Back pay', entry_ids: [entry.id] }, 'alice');
      await assert.rejects(pay(entry), /a pay run already has it/);
      await service.applyPayrollBatchAction(org, run.id, { action: 'void', actor: { user_id: 'alice' } });
      await assert.rejects(service.createPayrollBatch(org, { schedule_id: weekly.id, pay_date: day(2), run_type: 'off_cycle', reason: 'Back pay', entry_ids: [eighty.id] }, 'alice'), /already recorded as paid/);
    });

    await t.test('the pay run pays the back pay and takes the payment off; a payment that names nothing is as before', async () => {
      const before = (await read('upcoming')).upcoming.find((row: any) => row.schedule.id === weekly.id).employees.find((item: any) => item.payee.id === 'kevin').accrued;
      const entry = await correction(7000); await pay(entry);
      const upcoming = (await read('upcoming')).upcoming.find((row: any) => row.schedule.id === weekly.id).employees.find((item: any) => item.payee.id === 'kevin').accrued;
      assert.deepEqual([upcoming.gross_cents, upcoming.off_cycle_cents, upcoming.net_cents], [before.gross_cents + 7000, before.off_cycle_cents + 7000, before.net_cents]);
      const waits = await waiting(), loose = await pay(null, { amount_cents: 600 });
      assert.deepEqual([loose.entry_id, loose.status, await waiting()], ['', 'waiting', waits]);
      assert.equal('entry_id' in ((await store.readPayrollLedgerEntry(org, loose.id)).metadata as any).off_cycle_payment, false);
    });
  } finally { await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
