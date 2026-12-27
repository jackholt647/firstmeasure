import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The upcoming preview (every Payroll screen waits for it) reads each thing once and resolves a clawback cap once per
// payee. `reference` below is the preview as it was: the ledger read again for every schedule and every payee's pay
// resolved again for every pay date. The two must say exactly the same, whatever a company has in its ledger.
const ORG = 'org_upcoming_equality';

test('the upcoming preview says exactly what reading everything again for every pay date said', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-upcoming-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), store = await import('../payroll/storage.js'), service = await import('../payroll/service.js'), rules = await import('../payroll/pay-rules.js');
  const { payrollOccurrences } = await import('../payroll/schedule.js');
  const text = (value: unknown) => String(value ?? '').trim(), actor = { userId: 'owner' };

  const { payrollPayeeType } = await import('../payroll/schemas.js');
  const payeeOf = (entry: any) => ({ type: payrollPayeeType(entry?.payee?.type), id: text(entry?.payee?.id), name: text(entry?.payee?.name), worker_type: ['subcontractor', 'independent_contractor'].includes(text(entry?.payee?.worker_type)) ? text(entry.payee.worker_type) : 'employee' });
  async function previewPayee(schedule: any, entries: any[], projected: boolean) {
    const positives = entries.filter((entry) => entry.remaining_cents > 0 && (text(entry.state) === 'projected') === projected);
    const negatives = entries.filter((entry) => entry.remaining_cents < 0 && (projected ? true : text(entry.state) !== 'projected'));
    const gross = positives.reduce((sum, entry) => sum + entry.remaining_cents, 0), payee = payeeOf(entries[0]);
    const deductible = positives.filter((entry) => text(entry.kind) !== 'reimbursement').reduce((sum, entry) => sum + Number(entry.remaining_cents || 0), 0);
    const chosen = await rules.resolvePaySchedule(ORG, { type: payee.type, id: payee.id }, '*');
    const cap = Math.max(0, Math.min(100, Number(chosen?.clawback_cap_percent ?? schedule.clawback_cap_percent ?? 100)));
    const plan: { entry: any; applied: number }[] = [];
    let left = Math.max(0, deductible), offCycle = 0, clawback = 0;
    for (const entry of negatives.filter(service.isOffCyclePayment)) { const applied = Math.min(left, Math.abs(entry.remaining_cents)); if (!applied) break; plan.push({ entry, applied }); left -= applied; offCycle += applied; }
    let capLeft = Math.min(left, Math.floor(Math.max(0, deductible) * cap / 100));
    for (const entry of negatives.filter((candidate) => !service.isOffCyclePayment(candidate))) { const applied = Math.min(capLeft, Math.abs(entry.remaining_cents)); if (!applied) break; plan.push({ entry, applied }); capLeft -= applied; clawback += applied; }
    const subgroups: Record<string, number> = {};
    for (const entry of positives) { const subgroup = text(entry.subgroup || entry.kind || 'other'); subgroups[subgroup] = (subgroups[subgroup] || 0) + entry.remaining_cents; entry.remaining_cents = 0; }
    for (const { entry, applied } of plan) entry.remaining_cents += applied;
    if (offCycle) subgroups.off_cycle = -offCycle;
    if (clawback) subgroups.clawback = -clawback;
    return {
      payee, worker_type: payee.worker_type, gross_cents: gross, commission_cents: positives.filter((entry) => text(entry.kind) === 'commission').reduce((sum, entry) => sum + Number(entry.amount_cents || 0), 0),
      deduction_cents: offCycle + clawback, off_cycle_cents: offCycle, clawback_cents: clawback, net_cents: gross - offCycle - clawback, subgroup_totals: subgroups,
      entry_count: positives.length + negatives.filter((entry) => Math.abs(Number(entry.amount_cents || 0)) !== Math.abs(entry.remaining_cents)).length
    };
  }
  async function reference(options: { from: string; through: string; include_projected?: unknown }) {
    const { from, through } = options, includeProjected = options.include_projected !== false && text(options.include_projected) !== '0';
    const schedules = await store.listPayrollSchedules(ORG, false), batches = await store.listPayrollBatches(ORG, { from, through, limit: 500 });
    const upcoming: any[] = [], diagnostics: any[] = [], sum = (items: any[], pick: (item: any) => number) => items.reduce((total, item) => total + Number(pick(item) || 0), 0);
    for (const schedule of schedules) {
      const entries: any[] = (await store.listAllPayrollLedgerEntries(ORG, { schedule_id: schedule.id, open_only: true }))
        .filter((entry) => text(entry.state) === 'accrued' || (includeProjected && text(entry.state) === 'projected')).map((entry) => ({ ...entry, remaining_cents: Number(entry.remaining_cents || 0) }));
      for (const occurrence of payrollOccurrences(schedule, from, through)) {
        const same = batches.filter((batch) => text(batch.schedule_id) === schedule.id && text(batch.pay_date) === occurrence.pay_date), drafted = same.find((batch) => text(batch.status) !== 'void');
        if (drafted) {
          const total = text(drafted.status) === 'paid' ? 0 : Number(drafted.total_cents || 0);
          upcoming.push({ ...occurrence, schedule, batch: drafted, employees: [], subcontractors: [], accrued_total_cents: total, projected_additional_cents: 0, forecast_total_cents: total });
          continue;
        }
        const groups = new Map<string, any[]>();
        for (const entry of entries.filter((row) => row.remaining_cents !== 0 && Date.parse(text(row.eligible_at)) <= Date.parse(occurrence.cutoff_at))) {
          const payee = payeeOf(entry), key = `${payee.type}:${payee.id}`;
          groups.set(key, [...(groups.get(key) || []), entry]);
        }
        const items: any[] = [];
        for (const group of groups.values()) {
          const accrued = await previewPayee(schedule, group, false);
          const projected = includeProjected ? await previewPayee(schedule, group, true) : { gross_cents: 0, deduction_cents: 0, net_cents: 0, subgroup_totals: {}, entry_count: 0 };
          if (accrued.entry_count || projected.entry_count) items.push({ payee: accrued.payee, worker_type: accrued.worker_type, accrued, projected, forecast_net_cents: accrued.net_cents + projected.net_cents });
        }
        upcoming.push({ ...occurrence, schedule, batch: same[0] || null, employees: items.filter((item) => item.worker_type === 'employee'), subcontractors: items.filter((item) => item.worker_type !== 'employee'),
          accrued_total_cents: sum(items, (item) => item.accrued.net_cents), projected_additional_cents: sum(items, (item) => item.projected.net_cents), forecast_total_cents: sum(items, (item) => item.forecast_net_cents) });
      }
    }
    const unassigned = await store.listAllPayrollLedgerEntries(ORG, { open_only: true, unassigned_only: true });
    if (unassigned.length) diagnostics.push({ code: 'unassigned_entries', count: unassigned.length, entry_ids: unassigned.slice(0, 50).map((entry) => entry.id) });
    upcoming.sort((left, right) => text(left.pay_date).localeCompare(text(right.pay_date)) || text(left.schedule.name).localeCompare(text(right.schedule.name)));
    return { from, through, schedules, upcoming, diagnostics };
  }

  try {
    await core.createOrganization({ id: ORG, name: 'Upcoming' });
    const people = ['ana', 'ben', 'cal', 'dee', 'eli', 'fay'];
    for (const id of people) await core.upsertDocument(ORG, 'users', { id, data: { name: id, status: 'active', worker_classification: id === 'fay' ? 'independent_contractor' : 'employee', access_role_ids: id === 'ben' ? ['salesperson'] : ['field'] } });
    await (await import('../connections/storage.js')).createOrganizationConnection(ORG, { id: 'acme', name: 'Acme' });
    const make = (name: string, extra: any) => store.createPayrollSchedule(ORG, { name, timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: 5 }, ...extra } as any);
    const weekly = await make('Weekly', { clawback_cap_percent: 40 }), monthly = await make('Monthly', { recurrence: { frequency: 'monthly', day_of_month: 15 } }), other = await make('Biweekly', { recurrence: { frequency: 'weekly', interval: 2, weekday: 3, anchor_date: '2026-07-01' }, clawback_cap_percent: 75 }), gone = await make('Old', {});
    const schedules = [weekly.id, monthly.id, other.id];

    // A ledger made by a fixed sequence, so a failure can be read again: earnings, reimbursements, clawbacks and payments
    // made outside a run, accrued and projected, over ten weeks and every schedule.
    let state = 20261227;
    const next = (below: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % below; };
    const payees: any[] = [...people.map((id) => ({ type: 'organization_user', id, name: id, ...(id === 'fay' ? { worker_type: 'independent_contractor' } : {}) })), { type: 'organization_connection', id: 'acme', name: 'Acme', worker_type: 'subcontractor' }, { type: 'organization_user', id: 'left_company', name: 'Someone gone' }];
    const post = async (count: number, tag: string) => {
      for (let index = 0; index < count; index++) {
        const roll = next(20), kind = ['hourly', 'piece_rate', 'commission', 'salary'][next(4)]!, amount = 1000 + next(90000), at = new Date(Date.UTC(2026, 6, 1 + next(70), 12)).toISOString();
        await store.upsertPayrollLedgerEntry(ORG, { payee: payees[next(payees.length)], schedule_id: schedules[next(3)], currency: 'USD', eligible_at: at, source_event_id: `${tag}-${index}`, state: next(4) ? 'accrued' : 'projected', ...({ kind, subgroup: kind, amount_cents: amount } as any),
          ...(roll < 4 ? { kind: 'clawback', subgroup: 'clawback', amount_cents: -amount * 2 } : roll < 6 ? { subgroup: 'off_cycle', amount_cents: -amount, state: 'accrued', metadata: { off_cycle_payment: { paid_on: '2026-07-01' } } } : roll < 9 ? { kind: 'reimbursement', subgroup: 'reimbursement' } : {}) } as any);
      }
    };
    await post(260, 'first');
    await store.upsertPayrollLedgerEntry(ORG, { payee: payees[0], schedule_id: gone.id, currency: 'USD', eligible_at: '2026-07-02T12:00:00.000Z', source_event_id: 'gone', kind: 'hourly', subgroup: 'hourly', amount_cents: 5000, state: 'accrued' } as any);
    await store.archivePayrollSchedule(ORG, gone.id, gone.revision);

    const same = async (label: string) => {
      for (const options of [{ from: '2026-07-01', through: '2026-09-20', include_projected: '1' }, { from: '2026-07-01', through: '2026-09-20', include_projected: false }, { from: '2026-08-05', through: '2026-08-20' }]) {
        const [now, before] = [await service.upcomingPayroll(ORG, options), await reference(options)];
        assert.deepEqual(JSON.parse(JSON.stringify(now)), JSON.parse(JSON.stringify(before)), `${label}: ${JSON.stringify(options)}`);
      }
      return (await service.upcomingPayroll(ORG, { from: '2026-07-01', through: '2026-09-20' })).upcoming as any[];
    };
    const taken = (upcoming: any[], id: string) => upcoming.flatMap((entry) => [...entry.employees, ...entry.subcontractors]).filter((item) => item.payee.id === id).map((item) => [item.accrued.clawback_cents, item.projected.clawback_cents]);

    await t.test('schedules with and without a cap of their own', async () => {
      const upcoming = await same('no choices');
      const items = upcoming.flatMap((entry) => [...entry.employees, ...entry.subcontractors]);
      // The ledger exercises what is compared, or being the same would prove nothing.
      for (const [what, met] of Object.entries({ clawbacks: items.some((item) => item.accrued.clawback_cents), 'payments outside a run': items.some((item) => item.accrued.off_cycle_cents), projections: items.some((item) => item.projected.gross_cents), subcontractors: upcoming.some((entry) => entry.subcontractors.length) })) assert.ok(met, what);
    });
    await t.test('a cap of a person\'s own, one for every employee and the company\'s', async () => {
      const before = taken(await same('before'), 'ana');
      await rules.savePaySetup(ORG, { payee: { type: 'organization_user', id: 'ana' }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: weekly.id, clawback_cap_percent: 5 }] }, actor);
      assert.notDeepEqual(taken(await same('own cap'), 'ana'), before, 'the cap changed what is taken off');
      await rules.savePayDefault(ORG, { subject: { type: 'worker_classification', id: 'employee' }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: monthly.id, clawback_cap_percent: 0 }] }, actor);
      await same('a cap on some');
      await rules.savePayDefault(ORG, { subject: { type: 'organization', id: ORG }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: other.id, clawback_cap_percent: 60 }] }, actor);
      await same('the company\'s cap');
    });
    await t.test('drafted and voided runs, new earnings since, and earnings on no schedule', async () => {
      const dates = (await service.upcomingPayroll(ORG, { from: '2026-07-01', through: '2026-09-20', include_projected: false })).upcoming.filter((entry: any) => entry.employees.length) as any[];
      const [first, second] = dates, expected = [...first.employees, ...first.subcontractors].filter((item: any) => item.accrued.gross_cents > 0);
      const run: any = await service.createPayrollBatch(ORG, { schedule_id: first.schedule.id, pay_date: first.pay_date }, 'owner');
      // What a run takes off comes from the same caps as the preview.
      assert.deepEqual(run.items.map((item: any) => [item.payee.id, item.gross_cents, item.deduction_cents, item.net_cents]).sort(), expected.map((item: any) => [item.payee.id, item.accrued.gross_cents, item.accrued.deduction_cents, item.accrued.net_cents]).sort());
      await same('one drafted');
      const voided: any = await service.createPayrollBatch(ORG, { schedule_id: second.schedule.id, pay_date: second.pay_date }, 'owner');
      await service.applyPayrollBatchAction(ORG, voided.id, { action: 'void', actor: { user_id: 'owner' } });
      await post(60, 'later');
      for (const index of [1, 2, 3]) await store.upsertPayrollLedgerEntry(ORG, { payee: payees[index], schedule_id: '', currency: 'USD', eligible_at: '2026-07-03T12:00:00.000Z', source_event_id: `none-${index}`, kind: 'commission', subgroup: 'commission', amount_cents: 700 * index, state: 'accrued' } as any);
      await same('voided, later earnings, unassigned');
      assert.equal((await service.upcomingPayroll(ORG, { from: '2026-07-01', through: '2026-07-10' })).diagnostics[0]!.count, 3);
    });
  } finally {
    await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
