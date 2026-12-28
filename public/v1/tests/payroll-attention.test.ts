import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// payroll.attention (docs/architecture/payroll-app.md): everything waiting on a person, in one list. It repeats what the
// existing readers say: each kind here is checked against the reader it comes from, and scope and permission hold.
test('one list says everything payroll has waiting on a person', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-attention-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), service = await import('../payroll/service.js'), store = await import('../payroll/storage.js');
  const { saveCapabilityValues } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  const org = 'org_attention', now = new Date(), iso = now.toISOString();
  try {
    await core.createOrganization({ id: org, name: 'Attention', timezone: 'UTC' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.self_service_earnings': true, 'payroll.pay_runs': true, 'platform.money': true });
    for (const [id, name] of [['alice', 'Alice Archer'], ['ben', 'Ben Boone'], ['sam', 'Sam South']]) await core.upsertDocument(org, 'users', { id: id!, data: { name, email: `${id}@example.com`, status: 'active', worker_classification: 'employee' } });
    await core.upsertDocument(org, 'projects', { id: 'p1', data: { title: '12 Maple St' } });
    const connections = await import('../connections/storage.js');
    await connections.createOrganizationConnection(org, { id: 'acme', name: 'Acme Roofing', payment_terms: { basis: 'net_days', net_days: 30 } });
    const caps = { effectiveByKey: { 'apps.payroll': true, 'payroll.self_service_earnings': true, 'payroll.pay_runs': true } };
    const auth = (permissions: Record<string, boolean>, extra: Record<string, unknown> = {}): any => ({ orgId: org, userId: 'alice', role: 'member', user: { id: 'alice', name: 'Alice' }, permissions, applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: caps, ...extra });
    const manager = auth({ manage_payroll: true, manage_company_settings: true }), ctx = userPublicationContext(manager), command = userPublicationContext(manager, { mode: 'command' });
    const target = { scope: 'organization' as const, organizationId: org };
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    const { ATTENTION_KINDS, ATTENTION_ITEMS_PER_KIND } = await import('../payroll/attention.js');
    const attention = async (args?: any, by: any = ctx) => { const result: any = await readPublishedData(by, { provider: 'payroll', export: 'attention', target, ...(args ? { args } : {}) }); assert.equal(result.status, 'ready', JSON.stringify(result)); return result.value; };
    const person = (id: string) => ({ type: 'organization_user', id, name: 'an old name' });

    await t.test('nothing waiting is nothing listed', async () => assert.deepEqual(await attention(), { total: 0, counts: {}, items: [], truncated: false, unavailable: [] }));

    const schedule = await store.createPayrollSchedule(org, { name: 'Weekly', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    let source = 0;
    const earn = async (id: string, amount: number, extra: any = {}) => (await service.recordPayrollLedgerEntries(org, [{ payee: person(id), kind: 'piece_rate', state: 'accrued', amount_cents: amount, currency: 'USD', worked_at: iso, source_event_id: `earning-${++source}`, ...extra } as any]))[0]! as any;
    await earn('alice', 5000, { schedule_id: schedule.id });

    await t.test('earnings on no pay schedule: one line a person, each reimbursement on its own', async () => {
      // A commission, like a reimbursement, may be earned before anyone chose what pays it.
      await earn('ben', 10000, { kind: 'commission' }); await earn('ben', 2500, { kind: 'commission' });
      const receipt = await earn('ben', 1999, { kind: 'reimbursement', subgroup: 'reimbursement', description: 'Nails', project_title: '12 Maple St' });
      const value = await attention();
      assert.deepEqual(value.counts, { reimbursement: 1, no_schedule: 1 }); assert.equal(value.total, 2);
      const [reimbursement, unscheduled] = value.items;
      assert.deepEqual([reimbursement.title, reimbursement.reason, reimbursement.amount_cents, reimbursement.ref, reimbursement.payee], ['Nails', '12 Maple St', 1999, { type: 'ledger_entry', id: receipt.id }, { type: 'organization_user', id: 'ben', name: 'Ben Boone' }]);
      assert.deepEqual([unscheduled.count, unscheduled.amount_cents, unscheduled.ref.id], [2, 12500, 'organization_user:ben']);
    });

    await t.test('corrections held for review and back pay asked for outside a run', async () => {
      const rule = { source: 'pay_rule', pay_rule: { rule_id: 'crew_hours' } };
      const held = await earn('alice', -4000, { schedule_id: schedule.id, state: 'projected', kind: 'clawback', description: 'Week of Dec 7', metadata: { ...rule, review_required: true, correction: { posted_cents: 90000, target_cents: 86000, handling: 'hold' } } });
      const back = await earn('ben', 3000, { schedule_id: schedule.id, metadata: { ...rule, off_cycle_requested: true } });
      const value = await attention({ kind: 'held' });
      assert.deepEqual(value.counts, { held: 1 });
      assert.deepEqual([value.items[0].before_cents, value.items[0].after_cents, value.items[0].amount_cents, value.items[0].title, value.items[0].ref.id], [90000, 86000, -4000, 'Week of Dec 7', held.id]);
      const pay = (await attention({ kind: 'back_pay' })).items; assert.deepEqual([pay.length, pay[0].ref.id, pay[0].amount_cents], [1, back.id, 3000]);
      // Settled where the list says it is settled: the line is gone.
      await invokeAction(command, { action: 'payroll.correction.decline', target: { ...target, id: held.id } }, {}, { idempotencyKey: 'decline' });
      assert.equal((await attention()).counts.held, undefined);
    });

    await t.test('what a pay rule could not work out: once per person, rule and reason, never as zero', async () => {
      await (await import('../payroll/pay-refresh.js')).listUnresolvedPay(org);
      const unit = (key: string, reason: string, day: string) => store.getPayrollDatabase().prepare(`INSERT INTO pay_rule_units (organization_id, payee_type, payee_id, rule_id, unit_key, digest, status, earned_at, error, evaluated_at) VALUES (?, 'organization_user', 'sam', 'crew_hours', ?, 'd', 'error', ?, ?, ?)`).run(org, key, day, reason, iso);
      await unit('w1', "Set this payee's hourly rate.", '2026-12-13'); await unit('w2', "Set this payee's hourly rate.", '2026-12-20'); await unit('w3', 'No project on the shift.', '2026-12-20');
      const value = await attention({ kind: 'unresolved' });
      assert.equal(value.counts.unresolved, 2);
      const rate = value.items.find((entry: any) => entry.reason.includes('hourly rate'));
      assert.deepEqual([rate.count, rate.amount_cents, rate.payee.name, rate.ref, rate.at], [2, null, 'Sam South', { type: 'rule', id: 'crew_hours' }, '2026-12-20']);
    });

    await t.test('shifts waiting are counted per person as Timesheets counts them; an open end time is its own line', async () => {
      const workforce = await import('../workforce/storage.js'), { listCrewTimeShifts } = await import('../workforce/crew_storage.js');
      await listCrewTimeShifts(org, { limit: 1 });
      const shift = (id: string, userId: string, daysAgo: number, status: string, state = 'closed', extra: Record<string, unknown> = {}) => {
        const start = new Date(now.getTime() - daysAgo * 86_400_000 - 8 * 3_600_000), end = new Date(start.getTime() + 8 * 3_600_000);
        return workforce.getWorkforceDatabase().prepare(`INSERT INTO crew_time_shifts (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 3, ?, ?)`)
          .run(id, org, userId, state, start.toISOString(), state === 'closed' ? end.toISOString() : null, JSON.stringify({ timesheet: { status }, ...extra }), iso, iso);
      };
      await shift('s1', 'ben', 1, 'pending'); await shift('s2', 'ben', 2, 'pending'); await shift('s3', 'ben', 3, 'approved'); await shift('s4', 'ben', 4, 'rejected'); await shift('s5', 'ben', 0, 'pending', 'active');
      await shift('s6', 'sam', 1, 'pending'); await shift('s7', 'sam', 2, 'pending', 'closed', { clock_out_review: { status: 'open', reason: 'claimed', recorded_out_at: iso, claimed_out_at: iso } });
      await shift('s8', 'sam', 40, 'pending');
      const value = await attention({ kind: 'shifts' });
      assert.deepEqual(value.items.map((entry: any) => [entry.payee.name, entry.count, entry.worked_seconds]).sort(), [['Ben Boone', 2, 57600], ['Sam South', 1, 28800]]);
      const { from, through } = value.items[0];
      assert.equal(new Date(`${from}T00:00:00Z`).getUTCDay(), 1); assert.equal(Date.parse(through) - Date.parse(from), 13 * 86_400_000);
      const sheets: any = await readPublishedData(ctx, { provider: 'payroll', export: 'timesheets', target, args: { from, through } });
      const waiting = sheets.value.timesheets.filter((row: any) => ['pending', 'clock_out_review'].includes(row.approval_status));
      const ends = await attention({ kind: 'end_time' });
      assert.equal(waiting.length, value.items.reduce((sum: number, entry: any) => sum + entry.count, 0) + ends.counts.end_time);
      assert.deepEqual([ends.items[0].ref, ends.items[0].revision, ends.items[0].claimed_out_at], [{ type: 'timesheet', id: 's7' }, 3, iso]);
      assert.equal((await attention({ kind: 'shifts', from: '2020-01-01', through })).items.find((entry: any) => entry.payee.id === 'sam').count, 2);
      // A correction of a week in which one of the person's shifts waits is about that shift: it is listed once the shift is decided.
      const correction = (id: string, unit: string, earned_on: string) => earn(id, -4000, { schedule_id: schedule.id, state: 'projected', kind: 'adjustment', metadata: { source: 'pay_rule', pay_rule: { rule_id: 'crew_hours', unit, earned_on }, review_required: true, correction: { posted_cents: 90000, target_cents: 86000, handling: 'hold' } } });
      await correction('ben', from, through); await correction('alice', from, through); await correction('sam', '2020-01-06', '2020-01-12');
      assert.deepEqual((await attention({ kind: 'held' })).items.map((entry: any) => entry.payee.id).sort(), ['alice', 'sam']);
    });

    await t.test('a finalized work order that has earned nothing, until it has', async () => {
      const completion = (id: string, extra: any = {}) => core.upsertDocument(org, 'labor_completions', { id, data: { commitment_id: `c_${id}`, list_id: `list_${id}`, project_id: 'p1', list_title: 'Tear-off', state: 'finalized', assignee: { type: 'organization_connection', id: 'acme', name: 'Acme' }, total_cents: 80000, unpriced_lines: 0, method: 'select_all', items: [], finalized_at: iso, ...extra } });
      await completion('one'); await completion('two', { unpriced_lines: 1, total_cents: 0 }); await completion('three', { state: 'reopened' });
      const items = (await attention({ kind: 'finalized' })).items;
      assert.deepEqual(items.map((entry: any) => [entry.ref.id, entry.amount_cents, entry.payee.name, entry.reason]).sort(), [['list_one', 80000, 'Acme Roofing', '12 Maple St'], ['list_two', null, 'Acme Roofing', '12 Maple St']]);
      await service.recordPayrollLedgerEntries(org, [{ payee: { type: 'organization_connection', id: 'acme', name: 'Acme' }, schedule_id: schedule.id, kind: 'piece_rate', state: 'accrued', amount_cents: 80000, currency: 'USD', worked_at: iso, source_event_id: 'pay_rule:one', metadata: { source: 'pay_rule', pay_rule: { rule_id: 'committed_labor', unit: 'c_one' } } } as any]);
      assert.deepEqual((await attention({ kind: 'finalized' })).items.map((entry: any) => entry.ref.id), ['list_two']);
    });

    await t.test('a bill payables paid that its pay run does not show', async () => {
      const payments = await import('../payments/storage.js');
      const run = async (action: string, input: any, id?: string) => (await invokeAction(command, { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `${action}:${JSON.stringify(input)}` })).value as any;
      const upcoming: any = await readPublishedData(ctx, { provider: 'payroll', export: 'upcoming', target });
      const next = upcoming.value.upcoming.find((row: any) => row.subcontractors.some((entry: any) => entry.payee.id === 'acme'));
      const batch = (await run('payroll.batch.create', { schedule_id: schedule.id, pay_date: next.pay_date })).batch;
      for (const action of [{ action: 'submit_approval', approvers: [{ user_id: 'alice' }] }, { action: 'approve' }, { action: 'finalize' }, { action: 'run' }]) await run('payroll.batch.action', action, batch.id);
      assert.equal((await attention({ kind: 'bill' })).total, 0, 'an open bill is not a problem');
      const bill: any = (await payments.listPayables(org, { include_void: true })).find((row: any) => row.kind === 'contractor_payroll');
      const doc = await core.readDocument(org, payments.PAYMENT_PAYABLE_COLLECTION, bill.id);
      await core.upsertDocument(org, payments.PAYMENT_PAYABLE_COLLECTION, { id: bill.id, data: { ...(doc.data as any), status: 'paid', paid_cents: bill.amount_cents } }, { replace: true });
      const [line] = (await attention({ kind: 'bill' })).items;
      assert.deepEqual([line.run_id, line.pay_date, line.payee.name, line.amount_cents, line.ref.id], [batch.id, batch.pay_date, 'Acme Roofing', bill.amount_cents, bill.id]);
      await run('payroll.bills.reconcile', {});
      assert.equal((await attention({ kind: 'bill' })).total, 0);
    });

    await t.test('one person only, a kind that does not exist, and the same list as an action', async () => {
      const all = await attention();
      assert.equal(all.total, all.items.length); assert.equal(all.total, Object.values(all.counts as Record<string, number>).reduce((sum, count) => sum + count, 0));
      assert.deepEqual(all.items.map((entry: any) => ATTENTION_KINDS.indexOf(entry.kind)), all.items.map((entry: any) => ATTENTION_KINDS.indexOf(entry.kind)).sort((a: number, b: number) => a - b));
      const sam = await attention({ payee_type: 'organization_user', payee_id: 'sam' });
      assert.ok(sam.total > 0 && sam.items.every((entry: any) => entry.payee.id === 'sam'));
      assert.equal(((await readPublishedData(ctx, { provider: 'payroll', export: 'attention', target, args: { kind: 'off_cycle' } })) as any).status, 'error');
      assert.deepEqual((await invokeAction(ctx, { action: 'payroll.attention.read', target }, {}, {})).value, all);
    });

    await t.test('people of branches the viewer cannot see are neither listed nor counted, and pay management is required', async () => {
      const branch = (id: string) => ({ id, name: id, status: 'active' });
      const structure = { branches: [branch('default'), branch('south')], catalog: { regions: [] }, users: [{ id: 'alice', branch_ids: ['default'] }, { id: 'ben', branch_ids: ['default'] }, { id: 'sam', branch_ids: ['south'] }], groups: [], connections: [{ id: 'acme', branch_ids: ['south'] }] };
      const local = userPublicationContext(auth({ manage_payroll: true }, { organizationStructure: structure, user: { id: 'alice', name: 'Alice', branch_id: 'default' }, capabilities: { effectiveByKey: { ...caps.effectiveByKey, 'platform.multiple_branches': true } } }));
      const shown = await attention(undefined, local);
      assert.ok(shown.total > 0); assert.equal(shown.items.some((entry: any) => ['sam', 'acme'].includes(entry.payee.id)), false); assert.equal(shown.total, shown.items.length);
      const crew = userPublicationContext(auth({ manage_payroll: false, manage_company_settings: false }));
      assert.equal((await readPublishedData(crew, { provider: 'payroll', export: 'attention', target }) as any).status, 'denied');
      await assert.rejects(invokeAction(crew, { action: 'payroll.attention.read', target }, {}, {}));
      const off = userPublicationContext(auth({ manage_payroll: true }, { capabilities: { effectiveByKey: { 'apps.payroll': false } } }));
      assert.notEqual((await readPublishedData(off, { provider: 'payroll', export: 'attention', target }) as any).status, 'ready');
    });

    await t.test('a long list is cut to size and still counted in full', async () => {
      for (let index = 0; index < ATTENTION_ITEMS_PER_KIND + 5; index += 1) await earn('ben', 100, { kind: 'reimbursement', subgroup: 'reimbursement' });
      const value = await attention({ kind: 'reimbursement' });
      assert.deepEqual([value.items.length, value.counts.reimbursement, value.total, value.truncated], [ATTENTION_ITEMS_PER_KIND, ATTENTION_ITEMS_PER_KIND + 6, ATTENTION_ITEMS_PER_KIND + 6, true]);
    });
  } finally { await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
