import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// One shift is paid once, whatever is decided about it in between (pay-refresh.ts `correctionDue`): approved, paid, taken
// back and approved again, through the timesheet, pay run and correction writers. Also runs on Postgres:
// node tests/run-embedded-postgres.mjs tests/payroll-held-corrections.test.ts
const RATE = 3420, SHIFT = 8 * RATE;
test('an approval taken back and given again pays the shift once', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-held-')), postgres = process.env.TEST_POSTGRES_URL || '';
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root }, postgres
    ? { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: postgres, POSTGRES_AUTO_MIGRATE: 'false' } : { FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), store = await import('../payroll/storage.js'), rules = await import('../payroll/pay-rules.js'), engine = await import('../payroll/pay-refresh.js');
  const { saveCapabilityValues, effectiveCapabilities } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { invokeAction } = await import('../platform/publication/actions.js');
  const org = 'org_held', actor = { userId: 'owner' };
  try {
    await core.createOrganization({ id: org, name: 'Held corrections', timezone: 'UTC' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'apps.crew': true, 'crew.time_clock': true, 'apps.timesheets': true, 'payroll.pay_runs': true, 'platform.money': true });
    await core.upsertDocument(org, 'users', { id: 'owner', data: { name: 'Owner', status: 'active' } });
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const auth: any = { orgId: org, userId: 'owner', role: 'owner', user: { id: 'owner', name: 'Owner' }, permissions: { '*': true, manage_payroll: true }, branchId: 'default', applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: await effectiveCapabilities(org), accessProfile: { roles: [] } };
    const command = userPublicationContext(auth, { mode: 'command' }), target = { scope: 'organization' as const, organizationId: org };
    let key = 0;
    const act = async (action: string, input: Record<string, unknown> = {}, id = '') => (await invokeAction(command, { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `held:${++key}` })).value as any;
    const schedule = await store.createPayrollSchedule(org, { name: 'Weekly', timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    await rules.savePayDefault(org, { subject: { type: 'organization', id: org }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: schedule.id }] }, actor);
    await (await import('../payroll/sample-pay-rules.js')).seedSamplePayRules(org, actor);
    await (await import('../workforce/crew_storage.js')).listCrewTimeShiftPage(org, { limit: 1 });
    const db = (await import('../workforce/storage.js')).getWorkforceDatabase(), now = new Date().toISOString();

    /** Someone with one eight-hour shift, waiting. `paid`: approved and in a pay run, so what follows is a correction. */
    const worker = async (id: string, paid = true) => {
      await core.upsertDocument(org, 'users', { id, data: { name: id, status: 'active', worker_classification: 'employee' } });
      await rules.savePaySetup(org, { payee: { type: 'organization_user', id }, entries: [{ kind: 'add', rule_id: 'hourly_time_clock', effective_from: '2026-01-01', params: { rate_cents: RATE } }] }, actor);
      await db.prepare(`INSERT INTO crew_time_shifts (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json, revision, created_at, updated_at) VALUES (?, ?, ?, 'closed', ?, ?, 0, ?, 1, ?, ?)`)
        .run(`shift-${id}`, org, id, '2026-06-01T08:00:00.000Z', '2026-06-01T16:00:00.000Z', JSON.stringify({ timesheet: { status: 'pending' } }), now, now);
      let revision = 1;
      const decide = async (action: string, more: Record<string, unknown> = {}) => { revision = (await act(`payroll.timesheet.${action}`, { expected_revision: revision, ...more }, `shift-${id}`)).revision; };
      const refresh = () => engine.refreshPayeeEarnings(org, { type: 'organization_user', id }, { context: userPublicationContext(auth) });
      const entries = async () => (await store.listPayrollLedgerEntries(org, { payee_id: id, limit: 200 })) as any[];
      const held = async () => (await entries()).filter((entry) => entry.state === 'projected');
      /** What they are paid, and what waits for a decision. */
      const stands = async () => { const list = await entries(), sum = (state: string) => list.filter((entry) => entry.state === state).reduce((total, entry) => total + entry.amount_cents, 0); return [sum('accrued'), sum('projected')]; };
      if (paid) {
        await decide('approve'); await refresh();
        await act('payroll.batch.create', { schedule_id: schedule.id, pay_date: nextPayDate() });
        assert.ok((await entries())[0].applied_cents, `${id} is in the pay run`);
      }
      return { id, decide, refresh, entries, held, stands };
    };
    // Each pay run needs a pay date of its own.
    let runs = 0;
    const nextPayDate = () => { const at = new Date(Date.UTC(2026, 6, 3 + 7 * runs++)); return at.toISOString().slice(0, 10); };

    await t.test('nothing paid yet: it is simply taken off and put back', async () => {
      const a = await worker('open', false);
      for (const [action, amount] of [['approve', SHIFT], ['reject', 0], ['approve', SHIFT], ['reject', 0], ['approve', SHIFT]] as const) {
        await a.decide(action); await a.refresh(); assert.deepEqual(await a.stands(), [amount, 0], action);
      }
    });

    await t.test('in a pay run: the held correction is withdrawn when the shift is approved again', async () => {
      const a = await worker('again');
      for (let round = 0; round < 3; round++) {
        await a.decide('reject'); await a.refresh();
        assert.deepEqual(await a.stands(), [SHIFT, -SHIFT]);
        assert.deepEqual((await a.held()).map((entry) => [entry.metadata.correction.posted_cents, entry.metadata.correction.target_cents]), [[SHIFT, 0]]);
        const [waiting] = await a.held();
        await a.decide('approve'); await a.refresh();
        assert.deepEqual(await a.stands(), [SHIFT, 0], 'paid once, nothing left to decide');
        await assert.rejects(act('payroll.projection.accrue', {}, waiting.id), /already decided/);
        await assert.rejects(act('payroll.correction.decline', {}, waiting.id), /held for review/);
      }
      assert.equal((await a.refresh()).posted.length, 0);
    });

    await t.test('without a refresh in between nothing happens at all', async () => {
      const a = await worker('quick');
      await a.decide('reject'); await a.decide('approve'); await a.refresh();
      assert.equal((await a.entries()).length, 1);
    });

    await t.test('hours corrected twice: one held correction, for the last answer', async () => {
      const a = await worker('hours');
      await a.decide('correct', { clocked_out_at: '2026-06-01T12:00:00.000Z' }); await a.decide('approve'); await a.refresh();
      assert.deepEqual(await a.stands(), [SHIFT, -4 * RATE]);
      await a.decide('correct', { clocked_out_at: '2026-06-01T14:00:00.000Z' }); await a.decide('approve'); await a.refresh();
      assert.deepEqual(await a.stands(), [SHIFT, -2 * RATE]); assert.equal((await a.held()).length, 1);
      await a.decide('correct', { clocked_out_at: '2026-06-01T17:00:00.000Z' }); await a.decide('approve'); await a.refresh();
      assert.deepEqual(await a.stands(), [SHIFT + RATE, 0], 'an hour more than was paid is back pay');
    });

    await t.test('accepted, then approved again: it is paid back once', async () => {
      const a = await worker('accepted');
      await a.decide('reject'); await a.refresh(); await act('payroll.projection.accrue', {}, (await a.held())[0].id);
      assert.deepEqual(await a.stands(), [0, 0]);
      await a.decide('approve'); await a.refresh(); assert.deepEqual(await a.stands(), [SHIFT, 0]);
      await a.refresh(); assert.deepEqual(await a.stands(), [SHIFT, 0]);
    });

    await t.test('declined: it stays settled, approving again pays nothing more, and a new rejection asks again', async () => {
      const a = await worker('declined');
      await a.decide('reject'); await a.refresh(); await act('payroll.correction.decline', { note: 'Let it stand' }, (await a.held())[0].id);
      await a.refresh(); assert.deepEqual(await a.stands(), [SHIFT, 0], 'not raised again');
      await a.decide('correct', { clocked_out_at: '2026-06-01T12:00:00.000Z' }); await a.decide('approve'); await a.refresh();
      assert.deepEqual(await a.stands(), [SHIFT, 0], 'letting it all stand lets half of it stand');
      await a.decide('correct', { clocked_out_at: '2026-06-01T16:00:00.000Z' }); await a.decide('approve'); await a.refresh();
      assert.deepEqual(await a.stands(), [SHIFT, 0], 'the shift was never taken off their pay');
      await a.decide('reject'); await a.refresh(); assert.deepEqual(await a.stands(), [SHIFT, -SHIFT]);
    });

    await t.test('decided while a refresh had not yet seen the new approval', async () => {
      const accepted = await worker('late-accept'), declined = await worker('late-decline');
      for (const [a, action] of [[accepted, 'payroll.projection.accrue'], [declined, 'payroll.correction.decline']] as const) {
        await a.decide('reject'); await a.refresh(); const [waiting] = await a.held();
        await a.decide('approve'); await act(action, {}, waiting.id); await a.refresh();
        assert.deepEqual(await a.stands(), [SHIFT, 0], action);
      }
    });

    await t.test('what is due, for increases held and declined too', () => {
      const entry = (state: string, amount_cents: number, metadata = {}) => ({ state, amount_cents, metadata });
      const declined = (amount: number) => entry('void', amount, { pay_rule_declined: true });
      const due = (target: number, ...entries: any[]) => { const found = engine.correctionDue(entries, target); return [found.due, found.waiting, found.ended.length]; };
      assert.deepEqual(due(100, entry('accrued', 100), entry('projected', -100)), [0, -100, 0]);
      assert.deepEqual(due(100, entry('accrued', 100), entry('void', -100, { pay_rule_withdrawn: true })), [0, 0, 0]);
      assert.deepEqual(due(60, entry('accrued', 100), declined(-40)), [0, 0, 0]);
      assert.deepEqual(due(50, entry('accrued', 100), declined(-40)), [-10, 0, 0], 'only what goes beyond what was let stand');
      assert.deepEqual(due(120, entry('accrued', 100), declined(-40)), [20, 0, 1]);
      assert.deepEqual(due(100, entry('accrued', 60), declined(40)), [0, 0, 0]);
      assert.deepEqual(due(60, entry('accrued', 60), declined(40)), [0, 0, 1], 'never paid, so nothing is taken back');
    });
  } finally { await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
