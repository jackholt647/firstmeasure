import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Every store points at a scratch folder before anything reads the environment.
const root = await mkdtemp(path.join(os.tmpdir(), 'demo-history-'));
Object.assign(process.env, Object.fromEntries(['PLATFORM', 'PRICEBOOK', 'SIGNUP_SANDBOX', 'MESSAGING', 'CHANNELS', 'CALLS'].map(key => [key + '_STORAGE_ROOT', path.join(root, key.toLowerCase())])));
Object.assign(process.env, { FIRSTMATE_ENV: 'test', NODE_ENV: 'test', FIRSTMEASURE_DATA_ENVIRONMENT: 'development', PLATFORM_HEARTBEAT_DISABLED: '1', EMAIL_OUTBOUND_DISABLED: '1', PLATFORM_SESSION_SECRET: 'demo-history-test-secret', FIRSTMEASURE_STORAGE_ROOT: path.join(root, 'fm') });

const NOW = Date.parse('2026-12-03T18:00:00Z');
const DAY = 86_400_000;
const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, city: 'Cincinnati', squares: 18 + (i % 25), has_gutters_lf: i % 20 ? null as unknown as number : 160 }));

// docs/architecture: the demo company's history (development/demo-history), the plan alone.
test('the demo history plan matches the profile, relative to launch', async () => {
  const { planDemoHistory, summarizePlan } = await import('../development/demo-history/plan.js');
  const plans = planDemoHistory({ now: NOW, addresses });
  const again = planDemoHistory({ now: NOW, addresses });
  assert.deepEqual(again, plans, 'deterministic');
  const s = summarizePlan(plans, NOW);
  assert.ok(s.by_stage.new! >= 3 && s.by_stage.new! <= 5);
  assert.ok(s.by_stage.appointment! >= 6 && s.by_stage.appointment! <= 9);
  assert.ok(s.by_stage.proposal! >= 18 && s.by_stage.proposal! <= 25);
  assert.ok(s.by_stage.signed! >= 8 && s.by_stage.signed! <= 12);
  assert.ok(s.by_stage.production! >= 3 && s.by_stage.production! <= 6);
  assert.ok(s.by_stage.completed! >= 130 && s.by_stage.completed! <= 160);
  assert.ok(s.by_stage.lost! >= 200 && s.by_stage.lost! <= 260);
  assert.ok(s.close_rate >= 0.44 && s.close_rate <= 0.52, `close rate ${s.close_rate} of inspected`);
  assert.ok(Math.abs(s.trailing_12m_invoiced - 1_600_000) < 20_000, `revenue ${s.trailing_12m_invoiced}`);
  assert.ok(s.overdue > 0 && s.outstanding > s.overdue, 'some finals are still open, a few past due');
  const iso = (t: number) => new Date(t).toISOString();
  for (const p of plans) {
    assert.ok(p.lead_at >= iso(NOW - 19 * 31 * DAY) && p.lead_at < iso(NOW), `${p.key} lead in the window`);
    const order = [p.lead_at, p.contacted_at, p.inspected_at, p.proposal_at, p.signed_at, p.completed_at].filter(Boolean) as string[];
    assert.deepEqual([...order].sort(), order, `${p.key} walks the lifecycle in order`);
    if (p.stage === 'completed') assert.ok(p.completed_at! < iso(NOW) && p.invoices.length && p.report);
    if (p.stage === 'appointment') assert.ok(p.appointment_at! > iso(NOW) && p.appointment_at! < iso(NOW + 8 * DAY) && p.report);
    if (p.stage === 'new') assert.ok(p.lead_at > iso(NOW - 2 * DAY) && !p.contacted_at);
    if (p.stage === 'signed') assert.ok(p.work[0]!.start_at > iso(NOW) && p.work[0]!.start_at < iso(NOW + 6 * 7 * DAY));
    if (p.stage === 'lost') assert.ok(p.lost_reason && p.lost_at! < iso(NOW));
    if (p.kind === 'replacement' && p.invoices.length === 3) assert.deepEqual(p.invoices.map(i => i.percent), [40, 30, 30]);
    for (const inv of p.invoices) if (inv.paid_at) assert.ok(inv.paid_at < iso(NOW) && inv.paid_at >= inv.issued_at);
    if (p.report) assert.ok(p.address.key.startsWith('cin-'), `${p.key} report address from the corpus`);
    if (p.stage === 'lost' && p.lost_stage === 'contact') assert.ok(!p.report);
  }
  const used = plans.filter(p => p.report).map(p => p.address.key);
  assert.equal(new Set(used).size, used.length, 'each corpus address is used once');
  {
  }
  const winter = plans.filter(p => p.completed_at && [11, 0, 1].includes(new Date(p.completed_at).getUTCMonth())).length;
  const summer = plans.filter(p => p.completed_at && [5, 6, 7].includes(new Date(p.completed_at).getUTCMonth())).length;
  assert.ok(summer > winter, `seasonal: summer ${summer} > winter ${winter}`);
  // No two roof jobs on one crew the same day.
  const busy = new Set<string>();
  for (const w of plans.flatMap(p => p.work)) if (w.assignee.kind === 'crew') {
    for (let d = +new Date(w.start_at); d <= +new Date(w.end_at); d += DAY) {
      const key = `${w.assignee.index}:${new Date(d).toISOString().slice(0, 10)}`;
      assert.ok(!busy.has(key), `crew double-booked ${key}`); busy.add(key);
    }
  }
  const noGutters = planDemoHistory({ now: NOW, addresses, trades: { gutters: false } });
  assert.ok(noGutters.length < plans.length && noGutters.every(p => !p.trades.includes('gutters')), 'a trade turned off drops its jobs');
  assert.equal(planDemoHistory({ now: NOW, addresses, trades: { roofing: false, gutters: false, siding: false } }).length, 0);
});

test('the demo clock shifts writers only inside its scope', async () => {
  const { atTime, prepareDemoClock } = await import('../development/demo-history/clock.js');
  await prepareDemoClock();
  const then = Date.parse('2025-06-01T15:00:00Z');
  const inside = await atTime(then, async () => { await new Promise(r => setTimeout(r, 5)); return [Date.now(), new Date().getTime(), new Date(0).getTime(), new Date() instanceof Date] as const; });
  assert.ok(Math.abs(inside[0] - then) < 1000 && Math.abs(inside[1] - then) < 1000);
  assert.equal(inside[2], 0, 'explicit dates are untouched');
  assert.equal(inside[3], true);
  assert.ok(Math.abs(Date.now() - new (globalThis.Date)().getTime()) < 50 && Date.now() > Date.parse('2026-01-01'), 'outside a scope the clock is real');
  let leaked = 0;
  await atTime(then, async () => { setTimeout(() => { leaked = Date.now(); }, 30); });
  await new Promise(r => setTimeout(r, 60));
  assert.ok(leaked > Date.parse('2026-01-01'), 'a timer started in a scope reads the real clock after it ends');
});

test('signed storage requests run on the real clock inside a shifted scope', async () => {
  const { atTime, onRealClock, prepareDemoClock } = await import('../development/demo-history/clock.js');
  await prepareDemoClock();
  const then = Date.parse('2025-06-01T15:00:00Z');
  // What the worker does to every S3 request: the request, and everything it awaits, reads the real clock.
  const seen = await atTime(then, async () => {
    const real = await onRealClock(async () => { await new Promise(r => setTimeout(r, 5)); return [Date.now(), new Date().getTime()]; });
    return { real, after: Date.now() };
  });
  assert.ok(seen.real.every(t => Math.abs(t - Date.now()) < 1000), 'the request signs with the real time');
  assert.ok(Math.abs(seen.after - then) < 1000, 'the scope around it is still shifted');
});

test('a sample of the demo history is written through the writers with backdated times', { timeout: 600_000 }, async () => {
  const signup = await import('../signup-sandbox/service.js'); await signup.ensureSeedData();
  const { authContext: ctx } = await signup.createTestInstance('swf_instant_full_org');
  // The history runs in its own process (worker.ts), never this one. It dies after 2 projects; starting again resumes.
  const { startDemoHistory, demoHistoryStatus } = await import('../development/demo-history/index.js');
  process.env.DEMO_HISTORY_TEST_EXIT_AFTER = '2';
  const crashed = await startDemoHistory(ctx, { now: NOW, limit: 8, concurrency: 2, wait: true });
  assert.deepEqual(crashed.features.unavailable, []);
  assert.equal(crashed.status, 'failed', JSON.stringify(crashed));
  assert.ok(crashed.done >= 2 && crashed.done < 8);
  delete process.env.DEMO_HISTORY_TEST_EXIT_AFTER;
  const resumed = await startDemoHistory(ctx, { now: Date.now(), limit: 8, concurrency: 2, wait: true });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.status, 'complete', JSON.stringify(resumed));
  const { readStatus } = await import('../development/demo-history/status.js');
  const result = (await readStatus(ctx.orgId)).result as any;
  // Known, reported elsewhere: the sales role the appointment policy asks for, and demo-company's own merchant.
  assert.deepEqual(Object.keys(result.failures).filter((k: string) => !k.startsWith('event.assignee_refused') && k !== 'payments.ready'), [], JSON.stringify(result.failures));
  assert.equal((await demoHistoryStatus(ctx.orgId)).status, 'complete');
  assert.equal(Date.now() > Date.parse('2026-01-01') && new Date().getFullYear() >= 2026, true, 'this process kept the real clock');
  const storage = await import('../platform/storage.js');
  const projects = await storage.listDocuments(ctx.orgId, 'projects');
  assert.equal(projects.length, 8);
  for (const p of projects) {
    const d = p.data as any;
    assert.ok(d.created_at < '2025-12-01' && d.lead_source?.received_at === d.created_at, 'the lead arrived when the plan says');
    assert.ok(d.lead_source?.kind);
    // Every assignee on the calendar is shown by its name: a ref saved without one showed the id (GP-601).
    for (const e of d.events || []) for (const r of e.resource_refs || []) if (r.role === 'crew' || r.role === 'assignee') assert.ok(r.name && r.name !== r.id, `${e.title}: ${r.kind} ${r.id} has no name`);
  }
  // Every job that went to production has a note pinned for the crew, by someone who manages projects.
  const pins = await (await import('../channels/storage.js')).getChannelsDatabase().prepare("SELECT text, pinned_by, metadata_json FROM messages WHERE organization_id = ? AND pinned_at IS NOT NULL").all(ctx.orgId) as any[];
  assert.ok(pins.some(m => String(m.text).startsWith("Here's what you need to do") && JSON.parse(m.metadata_json || '{}').project_note === true && m.pinned_by), JSON.stringify(pins.slice(0, 2)));
  const documents = (await storage.listDocuments(ctx.orgId, 'documents')).map(d => d.data as any).filter(d => d.document_type === 'proposal');
  assert.ok(documents.some(d => d.status === 'completed' || d.status === 'signed'), 'signed through the acceptance path');
  assert.ok(documents.every(d => String(d.delivery?.sent_at) < '2026-01-01'));
  const obligations = await storage.listDocuments(ctx.orgId, 'payment_obligations');
  const transactions = await storage.listDocuments(ctx.orgId, 'payment_transactions');
  assert.ok(obligations.length && transactions.length);
  // Never a real processor: cash and check recorded as such, cards and bank on the development simulator.
  assert.ok(transactions.every(t => ['check', 'cash'].includes(String((t.data as any).method?.type)) || String((t.data as any).processor?.provider) === 'mock'), JSON.stringify(transactions.map(t => [(t.data as any).method?.type, (t.data as any).processor?.provider])));
  assert.ok(transactions.every(t => String((t.data as any).received_at) < '2026-01-01'), 'paid when the plan says');
  const { listEventRecords } = await import('../work/storage.js');
  const activity = (await listEventRecords(ctx.orgId, { visibility: 'activity', limit: 500 })).filter((e: any) => e.type === 'lead.received');
  assert.ok(activity.length && activity.every((e: any) => String(e.created_at) < '2026-01-01'), 'activity is dated when it happened');
  // No duplicates from the resume: one invoice per obligation, one lead per project.
  const invoices = await storage.listDocuments(ctx.orgId, 'payment_invoices');
  const invoicedIds = invoices.flatMap(v => ((v.data as any).obligation_ids || []) as string[]);
  assert.equal(new Set(invoicedIds).size, invoicedIds.length, 'each obligation invoiced once');
  // The boards show each job where its work is: stages are started, never overridden, in each board's own order. Sales
  // holds every lead to signed or lost; a signed job is on the production board of each trade it has, once.
  const { listWorkBoards } = await import('../work/service.js');
  const { listPlanRecords } = await import('../work/storage.js');
  // Asked as the board app asks (the query string's "1"), so lost jobs are in its Lost column.
  const boards = (await listWorkBoards(ctx.orgId, { include_completed: '1' })) as any[];
  const PRODUCTION: Record<string, string> = { Roofing: 'demo_roofing', Gutters: 'demo_gutters', Siding: 'demo_siding' };
  assert.deepEqual(boards.map(b => b.id).sort(), ['demo_gutters', 'demo_roofing', 'demo_siding', 'generic_roofing'], 'Sales and one board per trade, and nothing else (a to-do is never a board)');
  const board = boards.find(b => b.id === 'generic_roofing');
  assert.deepEqual([board.title, board.sales], ['Sales', true]);
  const columnOn = (b: any) => new Map<string, string>(b.columns.flatMap((c: any) => (c.cards || []).map((card: any) => [card.project_id, c.title])));
  const column = columnOn(board);
  const expected: Record<string, string[]> = { new: ['First call'], appointment: ['Appointment'], proposal: ['Proposal'], signed: ['Signed'], production: ['Signed'], completed: ['Signed'], lost: ['Lost'] };
  const expectedProduction: Record<string, string[]> = { signed: ['Pre-production', 'Scheduled'], production: ['Scheduled', 'In production'], completed: ['Completed', 'Closed out'] };
  for (const p of projects) {
    const d = p.data as any, stage = String(d.demo_history?.stage);
    assert.ok(expected[stage]?.includes(column.get(p.id) || ''), `${stage} job is in ${column.get(p.id)}`);
    const plans = await listPlanRecords(ctx.orgId, { project_id: p.id });
    for (const [tag, id] of Object.entries(PRODUCTION)) {
      const where = columnOn(boards.find(b => b.id === id)).get(p.id);
      const on = plans.filter(plan => plan.template_id === id);
      if (!expectedProduction[stage] || !(d.tags || []).includes(tag)) { assert.equal(on.length, 0, `a ${stage} job is not on ${id}`); continue; }
      assert.equal(on.length, 1, `one ${id} plan for ${p.id}`);
      assert.ok(expectedProduction[stage]!.includes(where || ''), `${stage} ${tag} job is in ${where} on ${id}`);
    }
    // Paid in full and closed out: the project is complete.
    if (stage === 'completed' && (d.lifecycle?.status === 'completed')) assert.ok(String(d.lifecycle?.completed_at) < '2026-01-01');
  }
  assert.ok(projects.some(p => ['signed', 'production', 'completed'].includes((p.data as any).demo_history?.stage)), 'the sample has sold jobs');
  assert.ok(boards.every(b => b.columns.every((c: any) => (c.cards || []).every((card: any) => !card.manual_stage_override))), 'no MANUAL stages');
  // Checklists from the company's defaults: a safety checklist on every project, done and signed where work started;
  // the customer's punch list on completed jobs only, with what the customer asked for after the install.
  const { listProjectChecklists } = await import('../workforce/crew_storage.js');
  assert.ok(projects.some(p => (p.data as any).demo_history?.stage === 'completed') && projects.some(p => ['new', 'appointment', 'proposal', 'lost'].includes((p.data as any).demo_history?.stage)), 'the sample has finished jobs and open ones');
  for (const p of projects) {
    const d = p.data as any, stage = String(d.demo_history?.stage);
    const lists = (await listProjectChecklists(ctx.orgId, p.id)) as any[];
    const safety = lists.find(l => l.metadata?.setup_use_case === 'crew_safety');
    assert.ok(safety?.items?.length, `${stage} job has a safety checklist`);
    if (stage === 'completed') assert.ok(safety.items.every((i: any) => i.completed) && safety.metadata?.crew_signature?.signer_name, 'a finished job was done safely');
    if (['new', 'appointment', 'proposal', 'lost'].includes(stage)) assert.ok(safety.items.every((i: any) => !i.completed), `${stage}: nothing done yet`);
    const punch = lists.find(l => l.metadata?.setup_use_case === 'punchlist');
    if (stage !== 'completed') { assert.equal(punch, undefined, `no punch list on a ${stage} job`); continue; }
    assert.ok(punch && punch.items.length >= 1 && punch.items.length <= 4, JSON.stringify(punch?.items));
    // Raised by the customer, after the install day (when the crew did the safety checklist).
    const installed = safety.items.map((i: any) => String(i.completed_at)).sort().pop();
    for (const item of punch.items) {
      assert.equal(item.created_by_user_id, 'customer_portal');
      assert.ok(String(item.created_at) > installed, `${item.created_at} after ${installed}`);
    }
  }
  // Signed jobs: the proposal and signed-copy emails on the project (recorded, never delivered) and a priced work order.
  const { projectEmailThreads } = await import('../comms/service.js');
  const { listProjectMaterialLists } = await import('../materials/storage.js');
  for (const p of projects.filter(p => ['signed', 'production', 'completed'].includes(String((p.data as any).demo_history?.stage)))) {
    const subjects = ((await projectEmailThreads(ctx.orgId, p.id)) as any[]).map(t => String(t.subject));
    assert.ok(subjects.some(s => s.startsWith('Proposal:')) && subjects.some(s => s.startsWith('Signed:')), JSON.stringify(subjects));
    // The header's value: what the customer accepted.
    const { acceptedDocumentsValueCents } = await import('../documents/summary.js');
    const { listProjectDocuments } = await import('../documents/storage.js');
    assert.ok(Number(await acceptedDocumentsValueCents(ctx.orgId, await listProjectDocuments(ctx.orgId, p.id))) > 0, `${p.id} has a value`);
    // Every work order is priced: nothing waits for a figure the report does not have.
    const labor = ((await listProjectMaterialLists(ctx.orgId, p.id)) as any[]).filter(l => l.resource_type === 'labor');
    for (const list of labor) assert.ok(list.current_items?.every((i: any) => !i.metadata?.unresolved) && list.current_items.reduce((t: number, i: any) => t + Number(i.projected_total || 0), 0) > 0, JSON.stringify(list.current_items));
    // The proposal's lines are the ones its line-items step builds, so a roof's materials are the whole roof, not
    // only the shingles a one-line summary named.
    const tags = (p.data as any).tags || [];
    if (tags.includes('Replacement') && tags.includes('Roofing') && ['production', 'completed'].includes(String((p.data as any).demo_history?.stage))) {
      const { projectScopeSets } = await import('../materials/calculus.js');
      const ordered = ((await projectScopeSets(ctx.orgId, p.id)) as any[]).flatMap(s => s.lines || []).map((l: any) => String(l.name || l.product_id));
      // Here the jobs have no measurement report (no eaves or ridges): the roof's area still orders more than shingles.
      assert.ok(new Set(ordered).size >= 2 && ordered.some(name => /underlayment|feltbuster|tiger paw/i.test(name)), `${p.id} materials: ${JSON.stringify(ordered)}`);
    }
  }
  // Signing is dated when the customer signed, and nothing the office did is dated after launch.
  const allEvents = await listEventRecords(ctx.orgId, { limit: 500 }) as any[];
  const signedEvents = await listEventRecords(ctx.orgId, { type: 'document.signed', limit: 500 }) as any[];
  assert.ok(signedEvents.length && signedEvents.every(e => String(e.created_at) < '2026-01-01'), JSON.stringify(signedEvents.map(e => e.created_at)));
  assert.ok(allEvents.every(e => Date.parse(e.created_at) <= Date.now()), 'no activity from the future');
  // Every event is history, recorded as delivered: nothing waits for a worker, which would apply today's rules and
  // notifications to it once the company is ready. Its Feed posts the history wrote itself, dated when it happened.
  const { countOpenEventRecords } = await import('../work/storage.js');
  assert.equal(await countOpenEventRecords(ctx.orgId), 0, 'no work events left for a worker');
  // The company's setup (today) ran here as usual; the history's own events (dated in the past) were never run.
  const history = allEvents.filter(e => String(e.created_at) < '2026-01-01');
  assert.ok(history.length && history.every(e => e.status === 'completed' && Number(e.attempts) === 0), JSON.stringify([...new Set(history.map(e => `${e.type}:${e.status}:${e.attempts}`))]));
  if (await (await import('../platform/capabilities.js')).isCapabilityEnabled(ctx.orgId, 'platform.photos_feed')) {
    const channels = await import('../channels/storage.js');
    const feed = await channels.findChannelByDmKey(ctx.orgId, 'company-feed');
    const posts: any[] = [];
    for (let after = -1; feed;) {
      const page = await channels.listMessageRecords(ctx.orgId, feed.id, { after, limit: 200 }) as any[];
      posts.push(...page);
      if (page.length < 200) break;
      after = Number(page[page.length - 1].seq);
    }
    const byKey = new Map(posts.map(m => [String(m.metadata?.feed_key), m]));
    for (const e of activity) {
      const post = byKey.get(`activity:${e.id}`);
      assert.ok(post && String(post.created_at) === String(e.created_at), `a Feed post for ${e.type} ${e.id}, dated ${e.created_at}: ${post?.created_at}`);
    }
  }
  // The company channels: steady talk over the last weeks, every message on a weekday in working hours (Eastern).
  const channelStore = await import('../channels/storage.js');
  const { configuredOrganizationTimezone } = await import('../platform/timezone.js');
  const zone = (await configuredOrganizationTimezone(ctx.orgId, ctx.branchId || 'default')) || 'America/New_York';
  const company = (await channelStore.listChannelRecords(ctx.orgId, { includeArchived: true })).filter((c: any) => c.settings?.demo_history_key);
  const said = (await Promise.all(company.map((c: any) => channelStore.listMessageRecords(ctx.orgId, c.id, { limit: 500 } as any)))).flat() as any[];
  // Only with the Channels app on (the MVP configuration has it off): the history never turns an app on.
  const { isCapabilityEnabled } = await import('../platform/capabilities.js');
  const channelsApp = await isCapabilityEnabled(ctx.orgId, 'apps.channels');
  assert.ok(channelsApp ? said.length >= 30 : said.length === 0, `${said.length} company messages, Channels app ${channelsApp}`);
  for (const m of said) {
    const local = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', weekday: 'short', hour: '2-digit' }).formatToParts(new Date(m.created_at));
    const hour = Number(local.find(x => x.type === 'hour')!.value), weekday = local.find(x => x.type === 'weekday')!.value;
    assert.ok(hour >= 6 && hour < 18 && weekday !== 'Sat' && weekday !== 'Sun', `${m.text} at ${m.created_at}`);
  }
  if (channelsApp) assert.ok(said.some(m => m.parent_id), 'some replies are threads');
  // Dev web is a pool: a run on another node (a pid this host cannot see) is alive while its heartbeat is fresh.
  const { saveStatus } = await import('../development/demo-history/status.js');
  const { HEARTBEAT_STALE_MS } = await import('../development/demo-history/index.js');
  const elsewhere = { status: 'running' as const, run_id: 'other-node-run', host: (await import('node:os')).hostname(), pid: 2_147_000_000, done: 3, total: 8, started_at: new Date().toISOString(), finished_at: '', now: NOW };
  await saveStatus(ctx.orgId, { ...elsewhere, heartbeat_at: new Date().toISOString() });
  assert.equal((await demoHistoryStatus(ctx.orgId)).status, 'running', 'a fresh heartbeat from another node is alive, even with this hostname and a pid not running here (dev web nodes are clones)');
  assert.equal((await startDemoHistory(ctx, { limit: 8, wait: true })).status, 'running', 'no second worker while it runs');
  await saveStatus(ctx.orgId, { ...elsewhere, heartbeat_at: new Date(Date.now() - HEARTBEAT_STALE_MS - 1000).toISOString() });
  assert.equal((await demoHistoryStatus(ctx.orgId)).status, 'failed', 'a stale heartbeat is a stopped worker');
  assert.equal((await startDemoHistory(ctx, { limit: 8, wait: true })).status, 'complete', 'and the next start resumes it');
  // Starting a finished history again does nothing.
  assert.equal((await startDemoHistory(ctx, { limit: 8, wait: true })).status, 'complete');
  // A run stopped by a restart is resumed by itself, by exactly one node, and not again if it made no progress.
  const { claimStoppedDemoHistory, isStoppedRun } = await import('../development/demo-history/index.js');
  const finished = await readStatus(ctx.orgId);
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS - 1000).toISOString();
  await saveStatus(ctx.orgId, { ...finished, status: 'running', run_id: 'stopped-by-release', heartbeat_at: stale, done: 3, total: 8, result: undefined });
  assert.ok(isStoppedRun(await readStatus(ctx.orgId)));
  const claims = (await Promise.all([claimStoppedDemoHistory(ctx.orgId), claimStoppedDemoHistory(ctx.orgId)])).filter(Boolean);
  assert.equal(claims.length, 1, 'one node takes it');
  const taken = await readStatus(ctx.orgId);
  assert.ok(taken.status === 'running' && taken.run_id === claims[0] && taken.auto_resumed_at_done === 3);
  assert.equal(await claimStoppedDemoHistory(ctx.orgId), '', 'a fresh lease is not taken again');
  await saveStatus(ctx.orgId, { ...taken, heartbeat_at: stale });
  assert.equal(await claimStoppedDemoHistory(ctx.orgId), '', 'no progress since it last resumed by itself: not again at once');
  // A release can stop the resumed worker before it gets further: it is tried again after a wait, a few times, then left.
  const { autoResumeDue, AUTO_RESUME_RETRY_MS, AUTO_RESUME_TRIES } = await import('../development/demo-history/index.js');
  const waited = new Date(Date.now() - AUTO_RESUME_RETRY_MS - 1000).toISOString();
  await saveStatus(ctx.orgId, { ...taken, heartbeat_at: stale, auto_resumed_at: waited });
  assert.equal(autoResumeDue(await readStatus(ctx.orgId)), 'now');
  assert.ok(await claimStoppedDemoHistory(ctx.orgId), 'tried again after the wait');
  const again = await readStatus(ctx.orgId);
  assert.equal(again.auto_resumes, 2);
  await saveStatus(ctx.orgId, { ...again, heartbeat_at: stale, auto_resumed_at: waited, auto_resumes: AUTO_RESUME_TRIES });
  assert.equal(autoResumeDue(await readStatus(ctx.orgId)), 'never', 'no progress over every try: left for a person');
  assert.equal(await claimStoppedDemoHistory(ctx.orgId), '');
  await saveStatus(ctx.orgId, { ...again, heartbeat_at: stale, done: 4 });
  assert.equal(autoResumeDue(await readStatus(ctx.orgId)), 'now', 'progress since: resumed at once');
  await saveStatus(ctx.orgId, { ...taken, status: 'failed', stopped: false, error: 'boom' });
  assert.equal(isStoppedRun(await readStatus(ctx.orgId)), false, "the run's own failure is not a stop");
  // A person's Stop takes the lease (its worker exits at its next write), and the sweep leaves it for Resume.
  const { stopDemoHistory, STOPPED_BY_PERSON } = await import('../development/demo-history/index.js');
  await saveStatus(ctx.orgId, { ...taken, status: 'running', heartbeat_at: new Date().toISOString(), done: 4, total: 8 });
  const stoppedView = await stopDemoHistory(ctx.orgId, { settleMs: 0 });
  assert.equal(stoppedView.status, 'failed');
  const stoppedRun = await readStatus(ctx.orgId);
  assert.ok(stoppedRun.run_id && stoppedRun.run_id !== taken.run_id, 'the worker no longer holds the lease');
  assert.equal(stoppedRun.error, STOPPED_BY_PERSON);
  assert.equal(stoppedRun.done, 4, 'it keeps its progress');
  assert.equal(isStoppedRun(stoppedRun), false, 'not resumed by itself');
  assert.equal(await claimStoppedDemoHistory(ctx.orgId), '');
  assert.equal((await stopDemoHistory(ctx.orgId, { settleMs: 0 })).status, 'failed', 'stopping a stopped run does nothing');
  await saveStatus(ctx.orgId, finished);
});

test('a roof is sold with its own waste: the report\'s, else none added, never a made-up factor', async () => {
  const { planDemoHistory } = await import('../development/demo-history/plan.js');
  const sold = (waste_percent?: number) => planDemoHistory({ now: NOW, addresses: Array.from({ length: 397 }, (_, i) => ({ key: `w-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, squares: 30, waste_percent })) })
    .filter(p => p.address.key.startsWith('w-') && p.kind === 'replacement' && p.trades.includes('roofing'))
    .map(p => p.lines.find(l => l.trade === 'roofing')!.quantity);
  for (const [waste, squares] of [[12, 33.6], [undefined, 30]] as const) {
    const quantities = sold(waste);
    assert.ok(quantities.length > 50);
    assert.ok(quantities.every(q => Math.abs(q - squares) <= 1 / 6 + 0.01), `waste ${waste}: ${[...new Set(quantities)]}`);
  }
});
