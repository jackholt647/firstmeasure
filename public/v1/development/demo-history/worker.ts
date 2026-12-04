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
 * Input: one JSON argument { orgId, userId, profile, trades, now }. Progress and resume
 * checkpoints go to the organization's `onboarding_events/development_demo_history`.
 */
process.env.DEPLOYMENT_TOPOLOGY = 'cluster';
process.env.PLATFORM_PROCESS_ROLE = 'demo_history';
process.env.PLATFORM_HEARTBEAT_DISABLED = '1';
process.env.FIRSTMEASURE_JOB_WORKERS = '0';

const input = JSON.parse(process.argv[2] || '{}') as { orgId: string; userId: string; profile?: string; trades?: Record<string, boolean>; now: number; concurrency?: number; limit?: number };

async function main() {
  const { backgroundAuthContext } = await import('../../platform/auth.js');
  const { generateDemoHistory } = await import('./run.js');
  const { readStatus, saveStatus } = await import('./status.js');
  const ctx = await backgroundAuthContext(input.orgId, input.userId);
  const prior = await readStatus(input.orgId);
  const checkpoints = prior.checkpoints || {};
  let last = 0;
  const base = { status: 'running' as const, started_at: prior.started_at, now: input.now, pid: process.pid, profile: input.profile || '', trades: input.trades || {} };
  const result = await generateDemoHistory(ctx, {
    profile: input.profile, trades: input.trades as never, now: input.now, concurrency: input.concurrency, limit: input.limit, checkpoints,
    onProgress: (done, total, marks) => {
      // At most every two seconds: progress is for a person watching, not a log.
      // Tests stand in for a crash: the process dies after N projects, with its checkpoints saved.
      const crashAfter = process.env.NODE_ENV === 'test' ? Number(process.env.DEMO_HISTORY_TEST_EXIT_AFTER || 0) : 0;
      if (crashAfter && done >= crashAfter) { void saveStatus(input.orgId, { ...base, done, total, checkpoints: marks }).then(() => process.exit(3)); return; }
      if (done !== total && Date.now() - last < 2000) return;
      last = Date.now();
      void saveStatus(input.orgId, { ...base, done, total, checkpoints: marks }).catch(() => null);
    }
  });
  await saveStatus(input.orgId, { ...base, status: 'complete', done: result.created + result.skipped, total: result.created + result.skipped, finished_at: new Date().toISOString(), checkpoints: {}, result });
}

main().then(() => process.exit(0), async (error) => {
  console.error('Demo history failed', input.orgId, error);
  try {
    const { readStatus, saveStatus } = await import('./status.js');
    const prior = await readStatus(input.orgId);
    await saveStatus(input.orgId, { ...prior, status: 'failed', finished_at: new Date().toISOString(), error: String(error?.message || error).slice(0, 500) });
  } catch { /* the parent records the exit */ }
  process.exit(1);
});
