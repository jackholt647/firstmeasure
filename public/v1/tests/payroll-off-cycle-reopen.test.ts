import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// A run of chosen earnings stays the run of those earnings however often it is worked out again (service.ts
// `chosenRunEntries`). Also runs on Postgres: node tests/run-embedded-postgres.mjs tests/payroll-off-cycle-reopen.test.ts
test('an off-cycle run keeps the earnings chosen for it', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-chosen-')), postgres = process.env.TEST_POSTGRES_URL || '';
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root }, postgres
    ? { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: postgres, POSTGRES_AUTO_MIGRATE: 'false' } : { FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), service = await import('../payroll/service.js'), store = await import('../payroll/storage.js');
  const { saveCapabilityValues, effectiveCapabilities } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  const org = 'org_chosen', day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  try {
    await core.createOrganization({ id: org, name: 'Chosen', timezone: 'UTC' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
    for (const id of ['owner', 'kevin', 'nora', 'sam', 'tess']) await core.upsertDocument(org, 'users', { id, data: { name: id, email: `${id}@example.com`, status: 'active', worker_classification: 'employee' } });
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const auth: any = { orgId: org, userId: 'owner', role: 'owner', user: { id: 'owner', name: 'Owner' }, permissions: { '*': true, manage_payroll: true }, branchId: 'default', applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: await effectiveCapabilities(org), accessProfile: { roles: [] } };
    const command = userPublicationContext(auth, { mode: 'command' }), target = { scope: 'organization' as const, organizationId: org };
    let key = 0, source = 0;
    const act = async (action: string, input: Record<string, unknown> = {}, id = '') => (await invokeAction(command, { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `chosen:${++key}` })).value as any;
    const read = async (name: string, id = '') => { const result: any = await readPublishedData(userPublicationContext(auth), { provider: 'payroll', export: name, target: { ...target, ...(id ? { id } : {}) } }); assert.equal(result.status, 'ready', JSON.stringify(result)); return result.value; };

    /** Every case has a schedule of its own, so what one leaves open is never due in another. */
    const setup = async () => {
      const schedule = await store.createPayrollSchedule(org, { name: `Weekly ${++source}`, timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: new Date(`${day(3)}T12:00:00Z`).getUTCDay() } } as any);
      const earn = async (id: string, amount: number, more: any = {}) => (await act('payroll.ledger.post', { entries: [{ payee: { type: 'organization_user', id }, schedule_id: schedule.id, kind: 'hourly', state: 'accrued', amount_cents: amount, currency: 'USD', worked_at: `${day(-3)}T12:00:00.000Z`, source_event_id: `earning-${++source}`, ...more }] }))[0];
      const draft = async (entries: any[]) => (await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: day(1), run_type: 'off_cycle', reason: 'Early', entry_ids: entries.map((entry) => entry.id) })).batch;
      const step = async (run: any, action: string, more: any = {}) => (await act('payroll.batch.action', { action, ...more }, run.id)).batch;
      return { schedule, earn, draft, step };
    };
    const people = (run: any) => run.items.map((item: any) => [item.payee.id, item.net_cents]).sort();
    const dropped = (run: any) => run.metadata.left_out.map((entry: any) => [entry.payee.id, entry.amount_cents, entry.reason]).sort();

    await t.test('reopened, rejected and voided, it never takes in anybody else', async () => {
      const { earn, draft, step } = await setup();
      const chosen = [await earn('kevin', 80000), await earn('nora', 53500)];
      await earn('sam', 40000); await earn('kevin', 11200);
      const run = await draft(chosen);
      assert.deepEqual([run.total_cents, run.metadata.chosen_entry_ids.sort()], [133500, chosen.map((entry) => entry.id).sort()]);
      await earn('tess', 40000);
      const same = [['kevin', 80000], ['nora', 53500]];
      const again = await step(run, 'reopen');
      assert.deepEqual([again.total_cents, people(again), again.metadata.left_out, again.run_type], [133500, same, [], 'off_cycle']);
      await step(run, 'submit_approval', { approvers: [{ user_id: 'owner' }], metadata: { chosen_entry_ids: [], run_type: 'regular' } });
      await step(run, 'reject', { note: 'Check Nora' });
      assert.deepEqual(people(await step(run, 'reopen')), same, 'the choice is not changed by what an action is sent with');
      assert.equal((await step(run, 'void')).status, 'void');
      const restored = await step(run, 'reopen');
      assert.deepEqual([restored.status, people(restored)], ['draft', same]);
      const listed = (await read('batches')).find((entry: any) => entry.id === run.id);
      assert.equal(listed.metadata.chosen_entry_ids, undefined, 'a list of runs does not carry every id');
    });

    await t.test('a run made before the choice was kept goes by what it holds, and keeps that from then on', async () => {
      const { earn, draft, step } = await setup();
      const run = await draft([await earn('kevin', 30000), await earn('nora', 20000)]);
      await earn('sam', 9900);
      const db = store.getPayrollDatabase(), { chosen_entry_ids: _gone, ...old } = run.metadata;
      await db.prepare('UPDATE payroll_batches SET metadata_json=? WHERE organization_id=? AND id=?').run(JSON.stringify(old), org, run.id);
      const again = await step(run, 'reopen');
      assert.deepEqual([people(again), again.metadata.chosen_entry_ids.length], [[['kevin', 30000], ['nora', 20000]], 2]);
    });

    await t.test('what was taken back, in part or in full, comes off, and the run and its approver say so', async () => {
      const { earn, draft, step } = await setup();
      const back = await earn('kevin', 30000), part = await earn('nora', 20000), stays = await earn('sam', 10000);
      const run = await draft([back, part, stays]);
      await act('payroll.ledger.reverse', { source_event_id: `reverse-${++source}` }, back.id);
      await act('payroll.ledger.reverse', { source_event_id: `reverse-${++source}`, amount_cents: 5000 }, part.id);
      const again = await step(run, 'reopen');
      assert.deepEqual(people(again), [['nora', 15000], ['sam', 10000]]);
      assert.deepEqual(dropped(again), [['kevin', 30000, 'taken_back']]);
      await step(run, 'submit_approval', { approvers: [{ user_id: 'owner' }] });
      const waiting = (await read('my_approvals')).approvals.find((entry: any) => entry.id === run.id);
      assert.deepEqual(waiting.left_out.map((entry: any) => [entry.payee.name, entry.amount_cents, entry.reason]), [['kevin', 30000, 'taken_back']]);
      assert.deepEqual(dropped(await read('batch', run.id)), [['kevin', 30000, 'taken_back']]);
    });

    await t.test('what a voided run chose and another run or payment has paid since is not paid again', async () => {
      const { schedule, earn, draft, step } = await setup();
      const requested = { source: 'pay_rule', pay_rule: { rule_id: 'hours' }, back_pay: true, off_cycle_requested: true };
      const outside = await earn('kevin', 30000, { metadata: requested }), elsewhere = await earn('nora', 20000), left = await earn('sam', 10000);
      const run = await draft([outside, elsewhere, left]);
      await step(run, 'void');
      await act('payroll.offCycle.record', { payee: { type: 'organization_user', id: 'kevin' }, kind: 'hourly', amount_cents: 30000, paid_on: day(-1), entry_id: outside.id });
      const other = (await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: day(2), run_type: 'off_cycle', reason: 'Nora', entry_ids: [elsewhere.id] })).batch;
      const again = await step(run, 'reopen');
      assert.deepEqual(people(again), [['sam', 10000]]);
      assert.deepEqual(dropped(again), [['kevin', 30000, 'paid_outside'], ['nora', 20000, 'in_another_run']]);
      // The other run is given up: what was chosen here can be paid here again.
      await step(other, 'void');
      assert.deepEqual(people(await step(run, 'reopen')), [['nora', 20000], ['sam', 10000]]);
    });

    await t.test('with nothing left it is refused and stays as it was', async () => {
      const { earn, draft, step } = await setup();
      const only = await earn('kevin', 30000), run = await draft([only]);
      await earn('sam', 5000);
      await act('payroll.ledger.reverse', { source_event_id: `reverse-${++source}` }, only.id);
      await assert.rejects(step(run, 'reopen'), /Nothing chosen for this pay run is left to pay/);
      assert.deepEqual(people(await store.readPayrollBatch(org, run.id)), [['kevin', 30000]]);
    });

    await t.test('an off-cycle run for a period, with nothing chosen, takes in what is due in it', async () => {
      const { schedule, earn, step } = await setup();
      await earn('kevin', 30000);
      const { batch: run } = await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: day(1), run_type: 'off_cycle', period_start: day(-6), period_end: day(-1), reason: 'Last week' });
      await earn('sam', 5000); await earn('tess', 900, { worked_at: `${day(0)}T00:00:00.000Z` });
      for (let round = 0; round < 2; round++) assert.deepEqual(people(await step(run, 'reopen')), [['kevin', 30000], ['sam', 5000]]);
    });

    await t.test('the last day of its period ends where the schedule is, not in UTC', async () => {
      const { step } = await setup();
      const schedule = await store.createPayrollSchedule(org, { name: 'Chicago', timezone: 'America/Chicago', recurrence: { frequency: 'weekly', weekday: new Date(`${day(3)}T12:00:00Z`).getUTCDay() } } as any);
      const post = (id: string, worked_at: string) => act('payroll.ledger.post', { entries: [{ payee: { type: 'organization_user', id }, schedule_id: schedule.id, kind: 'hourly', state: 'accrued', amount_cents: 1000, currency: 'USD', source_event_id: `chicago-${++source}`, worked_at, eligible_at: worked_at }] });
      await post('kevin', `${day(0)}T04:30:00.000Z`); await post('sam', `${day(0)}T06:30:00.000Z`);
      const { batch: run } = await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: day(1), run_type: 'off_cycle', period_start: day(-6), period_end: day(-1), reason: 'Last week' });
      assert.deepEqual(people(run), [['kevin', 1000]]);
      assert.deepEqual(people(await step(run, 'reopen')), [['kevin', 1000]]);
    });

    await t.test('a regular run still takes in everything due', async () => {
      const { schedule, earn, step } = await setup();
      await earn('kevin', 30000);
      const { batch: run } = await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: day(3) });
      assert.equal(run.metadata.chosen_entry_ids, undefined);
      await earn('sam', 5000); await earn('kevin', 700);
      const again = await step(run, 'reopen');
      assert.deepEqual([people(again), again.metadata.left_out], [[['kevin', 30700], ['sam', 5000]], undefined]);
    });
  } finally { await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
