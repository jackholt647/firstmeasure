import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Someone who manages payroll in some branches changes pay only there, whatever id they name, over HTTP and through the
// published actions alike (payee-scope.ts). Also runs on Postgres: node tests/run-embedded-postgres.mjs tests/payroll-branch-writes.test.ts
test('payroll writes that name an earning, a run or a file keep to the branches the person manages', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-branches-')), postgres = process.env.TEST_POSTGRES_URL || '';
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', V1_LOG_LEVEL: 'error', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', EMAIL_OUTBOUND_DISABLED: '1', PLATFORM_STORAGE_ROOT: root }, postgres
    ? { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: postgres, POSTGRES_AUTO_MIGRATE: 'false' } : { FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
  const { closePlatformFixtureStores, enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  const app = await (await import('../src/app.js')).buildApp(); await app.ready();
  const core = await import('../platform/storage.js'), { env } = await import('../src/config/env.js'), { buildAuthContext } = await import('../platform/auth.js');
  const workforce = await import('../workforce/access.js'), store = await import('../payroll/storage.js'), { payrollOccurrences } = await import('../payroll/schedule.js');
  const { userPublicationContext } = await import('../platform/publication/context.js'), { invokeAction } = await import('../platform/publication/actions.js'), { readPublishedData, listPublishedData } = await import('../platform/publication/providers.js');
  const org = 'org_branch_writes', base = `/v1/payroll/organizations/${org}`, target = { scope: 'organization' as const, organizationId: org };
  const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  let key = 0, source = 0;
  try {
    await core.createOrganization({ id: org, name: 'Branches', timezone: 'UTC' });
    await enableExpandedPlatformFixture(org, { 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true, 'platform.multiple_branches': true });
    await core.upsertDocument(org, 'branch', { id: 'north', data: { name: 'North' } });
    // Before anybody signs in: who belongs where is read with the session.
    for (const [id, branch] of [['kevin', 'default'], ['nora', 'north']]) await core.upsertDocument(org, 'users', { id, data: { name: id, email: `${id}@example.test`, status: 'active', branch_id: branch, worker_classification: 'employee' } });
    const connections = await import('../connections/storage.js'), { readPaySetup } = await import('../payroll/pay-rules.js');
    const north = await connections.createOrganizationConnection(org, { name: 'North Gutters', relationship_type_ids: ['work_provider'], branch_ids: ['north'] }) as any;
    /** A person who signs in: what they send over HTTP, and the same as published actions. */
    const person = async (id: string, permissions: Record<string, boolean>, level = 'member') => {
      const identity = await core.createIdentity({ email: `${id}@example.test`, name: id });
      const role = level === 'owner' ? null : await workforce.createAccessRole(org, { name: `${id} role`, permissions } as any);
      await core.addIdentityMembership(String(identity.id), org, id, level);
      await core.upsertDocument(org, 'users', { id, data: { identity_id: identity.id, name: id, email: identity.email, status: 'active', branch_id: 'default', ...(role ? { access_role_ids: [role.id] } : { org_permissions: { level: 'owner', items: {} } }) } });
      const session = await core.createAuthSession({ identity_id: identity.id, organization_id: org, user_id: id, role: level });
      const cookie = `fm_platform_session=${session.sessionId}.${createHmac('sha256', env.platformSessionSecret).update(session.sessionId).digest('base64url')}`;
      const auth = await buildAuthContext(session.sessionId, session.session as any);
      return {
        auth,
        http: async (method: string, url: string, payload?: unknown) => { const response = await (app.inject as any)({ method, url: base + url, payload, headers: { cookie, 'x-platform-csrf': String(session.session.csrf_token) } }); let body: any = response.body; try { body = JSON.parse(response.body); } catch { /* A file. */ } return { status: response.statusCode as number, body }; },
        act: async (action: string, input: Record<string, unknown> = {}, id = '') => (await invokeAction(userPublicationContext(auth, { mode: 'command' }), { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `branch:${++key}` })).value as any,
        read: async (name: string, id = '', args: any = undefined) => await readPublishedData(userPublicationContext(auth), { provider: 'payroll', export: name, target: { ...target, ...(id ? { id } : {}) }, ...(args ? { args } : {}) } as any) as any
      };
    };
    const owner = await person('owner', {}, 'owner'), alice = await person('alice', { manage_payroll: true }), everywhere = await person('erin', { manage_payroll: true, manage_all_branches: true }), office = await person('omar', { manage_company_settings: true });
    assert.deepEqual([alice.auth.permissions.manage_payroll, alice.auth.capabilities?.effectiveByKey['platform.multiple_branches']], [true, true]);

    await store.savePayrollSettings(org, { approval_required: false });

    /** Every case has a schedule of its own, so what one leaves open is never due in another. */
    const setup = async () => {
      const schedule = await store.createPayrollSchedule(org, { name: `Weekly ${++source}`, timezone: 'UTC', recurrence: { frequency: 'weekly', weekday: new Date(`${day(3)}T12:00:00Z`).getUTCDay() } } as any);
      const earn = async (id: string, amount: number, more: any = {}) => (await owner.act('payroll.ledger.post', { entries: [{ payee: { type: 'organization_user', id }, schedule_id: schedule.id, kind: 'hourly', state: 'accrued', amount_cents: amount, currency: 'USD', worked_at: `${day(-3)}T12:00:00.000Z`, source_event_id: `earning-${++source}`, ...more }] }))[0];
      const chosen = (entries: any[], date = day(1)) => ({ schedule_id: schedule.id, pay_date: date, run_type: 'off_cycle', reason: 'Early', entry_ids: entries.map((entry) => entry.id) });
      const period = { schedule_id: schedule.id, pay_date: day(1), run_type: 'off_cycle', period_start: day(-6), period_end: day(-1), reason: 'Last week' };
      return { schedule, earn, chosen, period };
    };
    const people = (run: any) => run.items.map((item: any) => item.payee.id).sort();
    const everything = async () => JSON.stringify([await store.listAllPayrollLedgerEntries(org, {}), await store.listPayrollBatches(org, { limit: 500 })]);
    /** Both ways in give the one answer, and nothing has changed. */
    const refused = async (http: [string, string, unknown?], action: [string, Record<string, unknown>?, string?], who = alice) => {
      const before = await everything(), response = await who.http(...http);
      assert.deepEqual([response.status, response.body.error], [403, 'branch_scope_denied'], `${http[0]} ${http[1]}: ${JSON.stringify(response.body).slice(0, 300)}`);
      await assert.rejects(who.act(...action), (error: any) => { assert.equal(error.code, 'branch_scope_denied', `${action[0]}: ${error.message}`); return true; });
      assert.equal(await everything(), before, `${action[0]} changed something`);
    };

    await t.test('drafting a run: chosen earnings, a period or a pay date', async () => {
      const { schedule, earn, chosen, period } = await setup(), kevin = await earn('kevin', 30000), nora = await earn('nora', 20000);
      const draft = (input: Record<string, unknown>) => refused(['POST', '/batches', input], ['payroll.batch.create', input]);
      await draft(chosen([nora]));
      await draft(chosen([kevin, nora]));
      await draft(period);
      await draft({ schedule_id: schedule.id, pay_date: payrollOccurrences(schedule, day(0), day(9))[0]!.pay_date });
      assert.deepEqual(people((await alice.act('payroll.batch.create', chosen([kevin]))).batch), ['kevin']);
      assert.deepEqual(people((await everywhere.act('payroll.batch.create', chosen([nora], day(2)))).batch), ['nora']);
    });

    await t.test('reopening: a run that would take somebody in, or back in', async () => {
      const { earn, chosen, period } = await setup();
      await earn('kevin', 30000);
      const { batch: run } = await alice.act('payroll.batch.create', period);
      const nora = await earn('nora', 20000), reopen = (id: string) => refused(['POST', `/batches/${id}/actions`, { action: 'reopen' }], ['payroll.batch.action', { action: 'reopen' }, id]);
      await reopen(run.id);
      assert.deepEqual(people((await everywhere.act('payroll.batch.action', { action: 'reopen' }, run.id)).batch), ['kevin', 'nora']);
      // Now it holds somebody else's person, every step on it is refused.
      for (const action of ['reopen', 'void', 'run', 'paid', 'finalize']) await refused(['POST', `/batches/${run.id}/actions`, { action }], ['payroll.batch.action', { action }, run.id]);
      await owner.act('payroll.batch.action', { action: 'void' }, run.id);

      const more = await setup(), hers = await more.earn('nora', 7000), both = (await owner.act('payroll.batch.create', more.chosen([await more.earn('kevin', 5000), hers]))).batch;
      await owner.act('payroll.batch.action', { action: 'void' }, both.id);
      const other = (await owner.act('payroll.batch.create', more.chosen([hers], day(2)))).batch;
      assert.deepEqual(people((await owner.act('payroll.batch.action', { action: 'reopen' }, both.id)).batch), ['kevin']);
      const seen = (await alice.act('payroll.batch.action', { action: 'reopen' }, both.id)).batch;
      assert.deepEqual([people(seen), seen.metadata.left_out], [['kevin'], []], 'who was left out elsewhere is not named to her');
      await owner.act('payroll.batch.action', { action: 'void' }, other.id);
      await reopen(both.id);
      assert.ok(nora);
      assert.deepEqual(people(await store.readPayrollBatch(org, both.id)), ['kevin']);
    });

    await t.test('one person\'s line in a shared run, and what comes back with it', async () => {
      const { earn, chosen } = await setup(), run = (await owner.act('payroll.batch.create', chosen([await earn('kevin', 30000), await earn('nora', 20000)]))).batch;
      const item = (id: string) => run.items.find((entry: any) => entry.payee.id === id).id, patch = { status: 'run' };
      await refused(['PATCH', `/batches/${run.id}/items/${item('nora')}`, patch], ['payroll.batch.item.update', { item_id: item('nora'), ...patch }, run.id]);
      assert.deepEqual(people((await alice.act('payroll.batch.item.update', { item_id: item('kevin'), ...patch }, run.id)).batch), ['kevin']);
      const { body } = await alice.http('PATCH', `/batches/${run.id}/items/${item('kevin')}`, patch);
      assert.deepEqual([people(body.batch), body.batch.total_cents], [['kevin'], 30000]);
      assert.deepEqual(people((await everywhere.act('payroll.batch.item.update', { item_id: item('nora'), ...patch }, run.id)).batch), ['kevin', 'nora']);
    });

    await t.test('one earning: post, read, reverse, accrue, decline, and payments outside a run', async () => {
      const { schedule, earn } = await setup(), nora = await earn('nora', 20000), kevin = await earn('kevin', 10000), later = await earn('nora', 3000, { state: 'projected' }), his = await earn('kevin', 3000, { state: 'projected' });
      const reverse = () => ({ source_event_id: `reverse-${++source}` });
      const entry = (id: string) => ({ payee: { type: 'organization_user', id }, schedule_id: schedule.id, kind: 'adjustment', state: 'accrued', amount_cents: -500, currency: 'USD', source_event_id: `post-${++source}` });
      const input = entry('nora');
      await refused(['POST', '/ledger', input], ['payroll.ledger.post', { entries: [input] }]);
      await refused(['POST', '/ledger', { entries: [entry('kevin'), input] }], ['payroll.ledger.post', { entries: [entry('kevin'), input] }]);
      const { state: _state, ...projection } = input;
      assert.equal((await alice.http('POST', '/projections', projection)).body.error, 'branch_scope_denied');
      await refused(['POST', `/ledger/${nora.id}/reverse`, reverse()], ['payroll.ledger.reverse', reverse(), nora.id]);
      await refused(['POST', `/projections/${later.id}/accrue`], ['payroll.projection.accrue', {}, later.id]);
      const payment = { payee: { type: 'organization_user', id: 'nora' }, kind: 'hourly', amount_cents: 1000, paid_on: day(-1) };
      await owner.act('payroll.payDefault.save', { subject: { type: 'organization', id: org }, entries: [], schedules: [{ effective_from: '2026-01-01', schedule_id: schedule.id }] });
      await refused(['POST', '/off-cycle-payments', payment], ['payroll.offCycle.record', payment]);
      const paid = await owner.act('payroll.offCycle.record', payment);
      await refused(['DELETE', `/off-cycle-payments/${paid.id}`], ['payroll.offCycle.remove', {}, paid.id]);
      await assert.rejects(alice.act('payroll.correction.decline', {}, nora.id), (error: any) => error.code === 'branch_scope_denied');
      // Reading one, listing them and one person's earnings say the same over HTTP as published.
      assert.equal((await alice.http('GET', `/ledger/${nora.id}`)).body.error, 'branch_scope_denied');
      assert.deepEqual([...new Set((await alice.http('GET', `/ledger?schedule_id=${schedule.id}`)).body.entries.map((row: any) => row.payee.id))], ['kevin']);
      for (const name of ['records', 'batches']) {
        const pages = async (who: typeof alice) => JSON.stringify((await listPublishedData(userPublicationContext(who.auth), { provider: 'payroll', export: name, target }, { limit: 50 }) as any).items);
        assert.match(await pages(owner), /"nora"/); assert.doesNotMatch(await pages(alice), /"nora"/, `a page of ${name}`);
      }
      assert.equal((await alice.http('GET', '/earnings/payees/organization_user/nora')).body.error, 'branch_scope_denied');
      assert.equal((await alice.http('GET', '/earnings?payee_ids=kevin,nora')).body.error, 'branch_scope_denied');
      assert.equal((await alice.http('GET', '/earnings/payees/organization_user/kevin')).status, 200);

      assert.equal((await alice.http('POST', '/ledger', entry('kevin'))).status, 201);
      assert.equal((await alice.http('POST', `/ledger/${kevin.id}/reverse`, reverse())).status, 201);
      assert.equal((await alice.http('POST', `/projections/${his.id}/accrue`)).body.entry.state, 'accrued');
      assert.equal((await everywhere.http('POST', `/ledger/${nora.id}/reverse`, reverse())).status, 201);
      assert.equal((await everywhere.http('POST', `/projections/${later.id}/accrue`)).body.entry.state, 'accrued');
      await everywhere.act('payroll.offCycle.remove', {}, paid.id);
    });

    await t.test('how one person is paid: their setup, what they are projected to earn, and their classification', async () => {
      const { schedule, earn } = await setup(), of = (id: string, type = 'organization_user') => ({ type, id });
      await (await import('../payroll/sample-pay-rules.js')).seedSamplePayRules(org, { userId: 'owner' } as any);
      const change = (id: string) => ({ payee: of(id), entries: [{ kind: 'plan', plan_id: 'labor_by_commitment', effective_from: '2026-01-01' }], schedules: [{ effective_from: '2026-01-01', schedule_id: schedule.id }] });
      const terms = { worker_classification: 'employee', payment_terms: { basis: 'net_days', net_days: 7 } };
      const people = async () => JSON.stringify([await core.readDocument(org, 'users', 'nora'), await readPaySetup(org, of('nora') as any), await connections.readOrganizationConnection(org, north.id)]);
      const denied = async (action: string, input: Record<string, unknown>, id = '', who = alice) => {
        const before = await people();
        await assert.rejects(who.act(action, input, id), (error: any) => { assert.equal(error.code, 'branch_scope_denied', `${action}: ${error.message}`); return true; }, `${action} was let through`);
        assert.equal(await people(), before, `${action} changed something`);
      };
      await denied('payroll.paySetup.preview', change('nora'));
      await denied('payroll.paySetup.save', change('nora'));
      await denied('payroll.projectedEarnings.read', { payee: of('nora') });
      await denied('payroll.contractor.worker.update', terms, 'nora');
      const company = { expected_revision: north.revision, payment_terms: terms.payment_terms };
      await denied('payroll.contractor.company.update', company, north.id, office);
      assert.equal((await owner.act('payroll.contractor.company.update', company, north.id)).payment_terms.net_days, 7);
      // Her own people and herself, as before.
      for (const id of ['kevin', 'alice']) {
        await alice.act('payroll.paySetup.preview', change(id));
        assert.equal((await alice.act('payroll.paySetup.save', change(id))).payee.id, id);
        assert.ok(await alice.act('payroll.projectedEarnings.read', { payee: of(id) }));
        assert.equal((await alice.act('payroll.contractor.worker.update', terms, id)).payment_terms.net_days, 7);
      }
      await everywhere.act('payroll.paySetup.preview', change('nora'));
      assert.equal((await everywhere.act('payroll.paySetup.save', change('nora'))).payee.id, 'nora');
      assert.ok(await everywhere.act('payroll.projectedEarnings.read', { payee: of('nora') }));
      assert.equal((await everywhere.act('payroll.contractor.worker.update', terms, 'nora')).payment_terms.net_days, 7);
      // Everybody's projections: the action leaves out whom the published data leaves out.
      // What each person is owed, beside the pay dates.
      const owed = async (who: typeof alice) => (await who.read('dashboard')).value.owed.map((row: any) => row.payee.id);
      await earn('kevin', 1000); await earn('nora', 2000);
      const [hersOwed, allOwed] = [await owed(alice), await owed(owner)];
      assert.deepEqual([hersOwed.includes('kevin'), hersOwed.includes('nora'), allOwed.includes('nora')], [true, false, true]);
      const paid = async (who: typeof alice) => (await who.act('payroll.projectedEarnings.read')).payees.map((row: any) => row.payee.id).sort();
      assert.deepEqual([(await paid(alice)).includes('nora'), (await paid(owner)).includes('nora')], [false, true]);
    });

    await t.test('how one person is paid, read, resolved and worked out again: only for people of her branches', async () => {
      const { schedule } = await setup(), of = (id: string, type = 'organization_user') => ({ type, id }), ref = (id: string) => `organization_user:${id}`;
      for (const id of ['kevin', 'nora']) await owner.act('payroll.paySetup.save', { payee: of(id), entries: [{ kind: 'plan', plan_id: 'labor_by_commitment', effective_from: '2026-01-01' }], schedules: [{ effective_from: '2026-01-01', schedule_id: schedule.id }] });
      const failure = async (work: Promise<any>) => work.then((result) => ['denied', 'error'].includes(result?.status) ? JSON.stringify(result) : '', (error) => `${error.code} ${error.message}`);
      for (const name of ['pay_setup', 'pay_units']) {
        assert.match(await failure(alice.read(name, ref('nora'))), /branch/, `${name} was let through`);
        for (const [who, id] of [[alice, 'kevin'], [alice, 'alice'], [everywhere, 'nora'], [owner, 'nora']] as const) assert.equal((await who.read(name, ref(id))).status, 'ready', `${name} of ${id}`);
      }
      const listed = async (who: typeof alice) => (await who.read('pay_setups')).value.map((row: any) => row.payee.id);
      assert.deepEqual([(await listed(alice)).includes('nora'), (await listed(alice)).includes('kevin'), (await listed(owner)).includes('nora')], [false, true, true]);
      const denied = (action: string, input: Record<string, unknown>) => assert.rejects(alice.act(action, input), (error: any) => { assert.equal(error.code, 'branch_scope_denied', `${action}: ${error.message}`); return true; }, `${action} was let through`);
      await denied('payroll.paySchedule.resolve', { payee: of('nora') });
      assert.equal((await alice.act('payroll.paySchedule.resolve', { payee: of('kevin') })).schedule_id, schedule.id);
      assert.equal((await everywhere.act('payroll.paySchedule.resolve', { payee: of('nora') })).schedule_id, schedule.id);
      const before = await everything();
      await denied('payroll.earnings.refresh', { payees: [of('nora')] });
      await denied('payroll.earnings.refresh', { payees: [of('kevin'), of('nora')] });
      assert.equal(await everything(), before);
      const refreshed = async (who: typeof alice, input = {}) => { const result = await who.act('payroll.earnings.refresh', input); return [result.payees.map((row: any) => row.payee.id), result.hidden_payee_count]; };
      assert.deepEqual(await refreshed(alice, { payees: [of('kevin')] }), [['kevin'], undefined]);
      assert.deepEqual(await refreshed(everywhere, { payees: [of('nora')] }), [['nora'], undefined]);
      // Everyone's is worked out as before; what comes back names only whom she sees.
      const [hers, hidden] = await refreshed(alice), [all, none] = await refreshed(owner);
      assert.deepEqual([hers.includes('nora'), hidden > 0, all.includes('nora'), none], [false, true, true, undefined]);
      // With branches off there is nothing to keep apart.
      const one = { ...alice.auth, capabilities: { ...alice.auth.capabilities, effectiveByKey: { ...alice.auth.capabilities!.effectiveByKey, 'platform.multiple_branches': false } } } as any;
      assert.equal(((await readPublishedData(userPublicationContext(one), { provider: 'payroll', export: 'pay_setup', target: { ...target, id: ref('nora') } } as any)) as any).status, 'ready');
      assert.ok((await invokeAction(userPublicationContext(one, { mode: 'command' }), { action: 'payroll.earnings.refresh', target }, { payees: [of('nora')] }, { idempotencyKey: `branch:${++key}` })).value);
    });

    await t.test('a file made from a run holds, and shows, only the people of its reader', async () => {
      const { earn, chosen } = await setup(), run = (await owner.act('payroll.batch.create', chosen([await earn('kevin', 30000), await earn('nora', 20000)]))).batch;
      const input = { type: 'payroll_register', batch_id: run.id, format: 'csv' };
      const whole = await owner.act('payroll.artifact.generate', input), part = await alice.act('payroll.artifact.generate', input);
      const text = async (who: typeof alice, id: string) => String((await who.http('GET', `/artifacts/${id}/download`)).body);
      assert.match(await text(owner, whole.id), /nora/);
      const own = await text(alice, part.id);
      assert.match(own, /kevin/); assert.doesNotMatch(own, /nora/);
      const listed = async (who: typeof alice) => [(await who.http('GET', `/artifacts?batch_id=${run.id}`)).body.artifacts, (await who.read('artifacts', '', { batch_id: run.id })).value].map((rows: any) => rows.map((row: any) => row.id).sort());
      assert.deepEqual(await listed(alice), [[part.id], [part.id]]);
      assert.deepEqual(await listed(owner), [[whole.id, part.id].sort(), [whole.id, part.id].sort()]);
      const denied = await alice.http('GET', `/artifacts/${whole.id}/download`);
      assert.deepEqual([denied.status, denied.body.error], [403, 'branch_scope_denied']);
      assert.match(JSON.stringify(await alice.read('artifact', whole.id).catch((error: any) => ({ code: error.code, message: error.message }))), /branch/);
      assert.equal((await everywhere.http('GET', `/artifacts/${whole.id}/download`)).status, 200);
    });
  } finally {
    await app.close(); await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
