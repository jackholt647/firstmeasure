/**
 * Development-only: the demo history in a process of its own (`startDemoHistory` forks it).
 *
 * The history runs on a shifted clock (`clock.ts`), which must never reach the web process
 * other organizations' requests run in. Here it is the only work in the process: storage only,
 * no HTTP, and no loop that processes other organizations' queues. The process is a "cluster"
 * member with its own role, so work events are recorded (dated by the shifted clock) and left
 * for the platform worker, delivery workers and stats sync never start, and signing events are
 * delivered for this organization only (`drainSigningOutboxFor`).
 *
 * Input: one JSON argument { run_id, orgId, userId, profile, trades, now }. The worker holds the run's lease
 * (`run_id`), writes a heartbeat every 5 s so any web node can tell it is alive, and stops if another run takes over. Progress and resume
 * checkpoints go to the organization's `onboarding_events/development_demo_history`.
 */
process.env.DEPLOYMENT_TOPOLOGY = 'cluster';
process.env.PLATFORM_PROCESS_ROLE = 'demo_history';
process.env.PLATFORM_HEARTBEAT_DISABLED = '1';
process.env.FIRSTMEASURE_JOB_WORKERS = '0';
// A web process has one database connection; this process writes several projects at once, and a writer's
// transaction can wait on a nested query, so it needs a few (dev worker pools are 4; well inside the budget).
if (Number(process.env.POSTGRES_POOL_MAX || 1) < 4) process.env.POSTGRES_POOL_MAX = '4';

const input = JSON.parse(process.argv[2] || '{}') as { run_id: string; orgId: string; userId: string; profile?: string; trades?: Record<string, boolean>; now: number; concurrency?: number; limit?: number; repair?: boolean };

async function main() {
  const { hostname } = await import('node:os');
  const { backgroundAuthContext } = await import('../../platform/auth.js');
  const { generateDemoHistory } = await import('./run.js');
  const { readStatus, saveStatus } = await import('./status.js');
  // Every request to object storage (report copies, photos, files) is signed with the time it is sent, and the store
  // refuses one more than a few minutes off. The S3 client is shared by every scope in this process, and on a refusal it
  // keeps a clock "correction" it then applies to every later request, so one backdated request spoils the real-clock
  // ones too. So every storage request is sent on the real clock, whatever scope it is made from.
  const { S3Client } = await import('@aws-sdk/client-s3');
  const { onRealClock } = await import('./clock.js');
  const send = S3Client.prototype.send;
  S3Client.prototype.send = function (this: unknown, ...args: unknown[]) { return onRealClock(() => (send as (...a: unknown[]) => unknown).apply(this, args)); } as typeof send;
  const ctx = await backgroundAuthContext(input.orgId, input.userId);
  const prior = await readStatus(input.orgId);
  // This worker owns the status record while its lease (run_id) is the one recorded; every write is the whole record.
  const state: Record<string, unknown> = { ...prior, status: 'running', run_id: input.run_id, host: hostname(), pid: process.pid, now: input.now, profile: input.profile || '', trades: input.trades || {}, checkpoints: prior.checkpoints || {}, error: '', finished_at: '' };
  const write = async (patch: Record<string, unknown> = {}) => {
    Object.assign(state, patch, { heartbeat_at: new Date().toISOString() });
    const stored = await readStatus(input.orgId);
    // Another run took over (a later launch after this one was judged gone): stop, writing nothing.
    if (stored.run_id && stored.run_id !== input.run_id) { console.error('Demo history: another run holds the lease; stopping', input.orgId); process.exit(0); }
    await saveStatus(input.orgId, state as never);
  };
  await write();
  // Set the company up only if no run did yet, and keep its ids: demo-company is set up once per organization.
  if (!(state.company as { salesReps?: unknown } | undefined)?.salesReps) {
    const { loadCompany } = await import('./adapters.js');
    state.company = await loadCompany(ctx, { profile: input.profile, trades: input.trades as never });
    await write();
  }
  // A heartbeat every few seconds, on the real clock (this timer starts outside any shifted scope), so any node
  // can tell this run is alive without seeing this process.
  const heartbeat = setInterval(() => { void write().catch(() => null); }, 5000);
  let last = 0;
  // A copy of a master company is a person waiting: this run pauses between projects while one is running.
  const { waitWhileCopying } = await import('../../signup-suite/copies.js');
  const result = await generateDemoHistory(ctx, {
    pause: () => waitWhileCopying(),
    profile: input.profile, trades: input.trades as never, now: input.now, concurrency: input.concurrency, limit: input.limit, checkpoints: prior.checkpoints || {}, company: state.company as never, repair: input.repair, legacyIds: state.id_scheme !== 'project',
    onProgress: (done, total, marks) => {
      // Tests stand in for a crash: the process dies after N projects, with its checkpoints saved.
      const crashAfter = process.env.NODE_ENV === 'test' ? Number(process.env.DEMO_HISTORY_TEST_EXIT_AFTER || 0) : 0;
      if (crashAfter && done >= crashAfter) { clearInterval(heartbeat); void write({ done, total, checkpoints: marks }).then(() => process.exit(3)); return; }
      Object.assign(state, { done, total, checkpoints: marks });
      // At most every two seconds: progress is for a person watching, not a log.
      if (done !== total && Date.now() - last < 2000) return;
      last = Date.now();
      void write().catch(() => null);
    }
  });
  clearInterval(heartbeat);
  const counts = { status: 'complete', done: result.created + result.skipped, total: result.created + result.skipped, finished_at: new Date().toISOString(), checkpoints: {} };
  if (!input.repair) { await write({ ...counts, result }); return; }
  // A repair: the original run's result stays, with the retried steps' failures replaced by what is still failing.
  const original = (state.result || {}) as { failures?: Record<string, unknown> };
  const failures = { ...(original.failures || {}) };
  for (const key of ['report', 'complete', 'photos.samples', 'checklist.item']) { if (result.failures[key]) failures[key] = result.failures[key]; else delete failures[key]; }
  await write({ ...counts, repairing: false, repair_result: result, result: { ...original, failures } });
}

main().then(() => process.exit(0), async (error) => {
  console.error('Demo history failed', input.orgId, error);
  try {
    const { readStatus, saveStatus } = await import('./status.js');
    const prior = await readStatus(input.orgId);
    if (!prior.run_id || prior.run_id === input.run_id) await saveStatus(input.orgId, { ...prior, status: 'failed', stopped: false, finished_at: new Date().toISOString(), error: String(error?.message || error).slice(0, 500) });
  } catch { /* the parent records the exit */ }
  process.exit(1);
});
