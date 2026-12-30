import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Payroll settings (GP-743): everyone's pay in one answer (payroll/pay-overview.ts), the time clock rules a customer may
// change (payroll/time-rules.ts), and what the assistant beside the settings opens with and fills in (payroll/settings-flow.ts).
const ORG = 'org_payroll_settings';

test('payroll settings: the overview, the time rules, the opening and the fill', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-settings-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const core = await import('../platform/storage.js'), store = await import('../payroll/storage.js'), rules = await import('../payroll/pay-rules.js');
  const { saveCapabilityValues, effectiveCapabilities } = await import('../platform/capabilities.js');
  const { userPublicationContext } = await import('../platform/publication/context.js'), { readPublishedData } = await import('../platform/publication/providers.js'), { invokeAction } = await import('../platform/publication/actions.js');
  // After the application's own modules, which it is read by.
  (await import('../platform/publication/bootstrap.js')).initializePublication();
  const flow = await import('../payroll/settings-flow.js');
  try {
    await core.createOrganization({ id: ORG, name: 'Payroll settings' });
    await saveCapabilityValues(ORG, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'payroll.commissions': true, 'apps.crew': true, 'crew.time_clock': true });
    for (const [id, more] of [['ana', {}], ['ben', {}], ['cal', { worker_classification: 'independent_contractor' }], ['owner', {}]] as const) await core.upsertDocument(ORG, 'users', { id, data: { name: `${id[0]!.toUpperCase()}${id.slice(1)} Reyes`, status: 'active', worker_classification: 'employee', ...more } });
    const auth = async (permissions: any = { manage_payroll: true }) => ({ orgId: ORG, userId: 'owner', role: 'member', permissions, applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: await effectiveCapabilities(ORG) }) as any;
    const target = { scope: 'organization' as const, organizationId: ORG };
    const overview = async () => { const result: any = await readPublishedData(userPublicationContext(await auth()), { provider: 'payroll', export: 'pay_overview', target }); assert.equal(result.status, 'ready', JSON.stringify(result)); return result.value; };
    const act = async (id: string, input: any, permissions?: any) => ((await invokeAction(userPublicationContext(await auth(permissions), { mode: 'command' }), { action: id, target }, input, { idempotencyKey: `${id}:${JSON.stringify(input)}` })) as any).value;
    const person = (value: any, id: string) => value.people.find((row: any) => row.payee.id === id);

    await t.test('nobody paid yet', async () => {
      const value = await overview();
      assert.equal(value.counts.paid, 0);
      assert.equal(value.counts.with_gaps, 0, 'not being paid here is not a gap');
      assert.match(flow.settingsOpening(value).content, /^Nobody is paid through payroll yet/);
    });

    const hourly = await rules.savePayRule(ORG, { name: 'Hourly', effective_from: '2026-01-01', definition: { grain: 'period', period: 'week', kind: 'hourly', inputs: { shifts: { source: { provider: 'payroll', export: 'time_shifts' }, date: 'clocked_out_at' } }, parameters: { rate_cents: { label: 'Hourly rate', type: 'cents' }, overtime_after: { label: 'Hours before overtime', type: 'number' } }, code: 'return null;' } }, { userId: 'owner' });
    const plan = await rules.savePayPlan(ORG, { name: 'Field', effective_from: '2026-01-01', rules: [{ rule_id: hourly.id }] }, { userId: 'owner' });
    await rules.savePayDefault(ORG, { subject: { type: 'worker_classification', id: 'employee' }, entries: [{ kind: 'plan', plan_id: plan.id, effective_from: '2026-01-01' }] }, { userId: 'owner' });
    await rules.savePaySetup(ORG, { payee: { type: 'organization_user', id: 'ana' }, entries: [{ kind: 'override', rule_id: hourly.id, params: { rate_cents: 3200 }, effective_from: '2026-01-01' }] }, { userId: 'owner' });

    await t.test('what each is paid by, whose figures they are and what is missing', async () => {
      const value = await overview(), ana = person(value, 'ana'), ben = person(value, 'ben'), cal = person(value, 'cal');
      assert.deepEqual([ana.pay[0].params, ana.pay[0].own, ana.pay[0].missing], [{ rate_cents: 3200 }, true, []]);
      assert.deepEqual([ben.pay[0].own, ben.pay[0].missing], [false, ['Hourly rate']], 'the overtime number may be left empty, the rate may not');
      assert.deepEqual(ana.gaps, [{ kind: 'schedule' }]);
      assert.deepEqual(ben.gaps.map((gap: any) => gap.kind), ['amount', 'schedule']);
      assert.deepEqual([cal.pay, cal.gaps], [[], []]);
      assert.match(flow.settingsOpening(value).content, /people have pay set up, but there is no pay day yet/);
    });

    const weekly = await store.createPayrollSchedule(ORG, { name: 'Weekly', timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    await rules.savePayDefault(ORG, { subject: { type: 'organization', id: ORG }, entries: [], schedules: [{ effective_from: '2020-01-01', schedule_id: weekly.id }] }, { userId: 'owner' });
    const now = new Date(), yesterday = new Date(now.getTime() - 86_400_000).toISOString();
    const earned = (id: string, amount_cents: number, at: string, metadata: any) => store.upsertPayrollLedgerEntry(ORG, { payee: { type: 'organization_user', id, name: id }, schedule_id: weekly.id, currency: 'USD', kind: 'hourly', subgroup: 'hourly', state: 'accrued', amount_cents, worked_at: at, eligible_at: at, source_event_id: `${id}:${at}:${metadata.pay_rule.rule_id}`, metadata } as any);
    await earned('ana', 50000, yesterday, { pay_rule: { rule_id: hourly.id, earned_on: yesterday.slice(0, 10) } });
    await earned('ana', 7000, new Date(now.getTime() - 60 * 86_400_000).toISOString(), { pay_rule: { rule_id: hourly.id } });
    await earned('ana', 900, yesterday, { pay_rule: { rule_id: 'another', earned_on: yesterday.slice(0, 10) } });

    await t.test('pay days, who is on them, and what a plan came to in the last 30 days', async () => {
      const value = await overview(), ana = person(value, 'ana');
      assert.deepEqual(ana.schedule, { id: weekly.id, name: 'Weekly' });
      assert.deepEqual(ana.gaps, []);
      const [field] = value.plans;
      assert.ok(field.payees.includes('organization_user:ana') && !field.payees.includes('organization_user:cal'));
      assert.equal(ana.earned_cents, 50900);
      assert.equal(field.earned_cents, 50000, 'only what its own rules earned');
      assert.equal(value.schedules[0].payees.length, 3);
      // Listed under the role or type each is paid by, everyone paid once, and each list adds up to its own figure.
      assert.equal(value.groups.reduce((sum: number, group: any) => sum + group.payees.length, 0), value.counts.paid);
      const cents = new Map(value.people.map((row: any) => [`${row.payee.type}:${row.payee.id}`, row.earned_cents]));
      for (const group of value.groups) assert.equal(group.earned_cents, group.payees.reduce((sum: number, key: string) => sum + cents.get(key)!, 0), group.id);
      assert.match(value.schedules[0].next_pay_date, /^\d{4}-\d{2}-\d{2}$/);
      const opening = flow.settingsOpening(value);
      assert.match(opening.content, /^Ben Reyes and Owner Reyes have no hourly rate set/);
      assert.equal(opening.suggested_replies[0], "Set Ben's hourly rate");
      assert.match(flow.settingsFacts(value), /Missing: Ben Reyes \(organization_user:ben\): no hourly rate/);
      // Who earned the most and what they are paid by, with the ids a fill needs: no lookup, and no question back.
      assert.match(flow.settingsFacts(value), /most first \(cents, USD\): Ana Reyes \(organization_user:ana[^)]*\) 50900, paid \S+ \{"rate_cents":3200\} their own, on Weekly/);
      assert.match(flow.ruleFacts(await rules.listPayRules(ORG), value.as_of), new RegExp(`Hourly \\(id ${hourly.id}, hourly; takes rate_cents`));
      const action = await act('payroll.payOverview.read', {});
      assert.deepEqual(action.counts, value.counts);
    });

    await t.test('time clock rules: only these, only by who manages payroll, in an order that makes sense', async () => {
      const before = await act('payroll.timeRules.read', {});
      assert.equal(before.time_clock, true);
      const after = await act('payroll.timeRules.save', { reminder_hours: 9, auto_clock_out_hours: 14, auto_accept: 'never' });
      assert.deepEqual([after.reminder_hours, after.auto_clock_out_hours, after.auto_accept, after.tolerance_minutes], [9, 14, 'never', before.tolerance_minutes]);
      await assert.rejects(() => act('payroll.timeRules.save', { reminder_hours: 14 }), /before the shift is closed/);
      await assert.rejects(() => act('payroll.timeRules.save', { 'crew.time_clock': false }));
      await assert.rejects(() => act('payroll.timeRules.save', {}));
      await assert.rejects(() => act('payroll.timeRules.save', { reminder_hours: 8 }, {}));
      assert.equal((await act('payroll.timeRules.save', { far_from_job_meters: 0 })).far_from_job_meters, 0);
    });

    await t.test('the assistant fills only what exists, in the units it is kept in', async () => {
      const fill = (args: any) => flow.normalizeSettingsFill(ORG, args);
      assert.match((await fill({ open: 'plan', values: { name: 'Sales' } })).errors[0]!, /filled in with the rules it pays by[\s\S]*Hourly/, 'a named plan that pays nothing is not shown as an answer');
      assert.deepEqual((await fill({ open: 'plan' })).errors, [], 'an empty form, asked for plainly, is');
      assert.deepEqual(await fill({ place: 'hours' }), { fill: { place: 'hours' }, errors: [] });
      const own = await fill({ open: 'pay', id: 'organization_user:ben', values: { rules: [{ rule_id: hourly.id, params: { rate_cents: 2850 } }], schedules: [{ schedule_id: weekly.id }] } });
      assert.deepEqual(own, { fill: { place: 'who', open: 'pay', id: 'organization_user:ben', values: { rules: [{ rule_id: hourly.id, params: { rate_cents: 2850 } }], schedules: [{ earning_kind: '*', schedule_id: weekly.id }] } }, errors: [] });
      const bad = await fill({ open: 'pay', id: 'ben', values: { rules: [{ rule_id: hourly.id, params: { rate_cents: 28.5, rate: 1 } }, { rule_id: 'nope' }], schedules: [{ schedule_id: 'nope' }] } });
      for (const said of [/id names whose pay/, /whole number of cents/, /has no "rate"; it takes rate_cents, overtime_after/, /No pay rule has the id "nope"/, /They are Weekly/]) assert.ok(bad.errors.some((error) => said.test(error)), String(said));
      assert.deepEqual((await fill({ open: 'schedule', values: { name: 'Biweekly', recurrence: { frequency: 'biweekly', weekday: 5 } } })).errors.length, 1, 'every two weeks needs a day to count from');
      assert.deepEqual((await fill({ open: 'schedule', values: { name: 'Monthly', recurrence: { frequency: 'monthly', day: 10 } } })).errors, []);
      assert.ok((await fill({ open: 'plan', values: { name: 'Sales', rules: [{ rule_id: hourly.id }] } })).errors.length === 0);
      assert.ok((await fill({ open: 'rule', values: { name: 'New' } })).errors.some((error) => /needs a definition/.test(error)));
      assert.ok((await fill({})).errors.length);
      const [tool] = flow.payrollSettingsTools, run: any = { orgId: ORG, ctx: await auth(), scratch: { threadSubjectId: '' }, subjectId: '', renders: [], input: {} };
      assert.notEqual(tool!.gate!(run), true, 'only in the settings\' own conversation');
      assert.equal(((await tool!.execute(run, { open: 'plan', id: plan.id })) as any).saved, false);
      assert.deepEqual(flow.settingsRenderOf(run.renders), { type: 'payroll_settings_draft', place: 'plans', open: 'plan', id: plan.id, values: {} });
    });
  } finally {
    await (store as any).closePayrollDatabase?.();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
