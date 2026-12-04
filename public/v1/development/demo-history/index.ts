/**
 * Development-only: the demo company's eighteen months of history, as a job.
 *
 * Writing ~400 projects through the real writers takes minutes, and runs on a shifted clock
 * (`clock.ts`), so it never runs in the web process: `startDemoHistory` forks `worker.ts`,
 * records that it started, and returns. The worker records progress and per-project
 * checkpoints in the organization (`demoHistoryStatus`). If the worker dies (crash, node
 * restart), starting again resumes: the same launch time, and each project picks up at its
 * next unfinished phase.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { Trade } from './plan.js';
import type { JsonObject } from '../../platform/storage.js';
import { ensureDemoHistoryFeatures } from './features.js';
import { publicStatus, readStatus, saveStatus, type DemoHistoryStatus } from './status.js';

export { generateDemoHistory } from './run.js';
export { planDemoHistory, summarizePlan, DEFAULT_PROFILE } from './plan.js';

export async function demoHistoryStatus(orgId: string) {
  return publicStatus(await reconcile(orgId, await readStatus(orgId)));
}

/** A worker that has not said it is alive for this long is gone (it writes every few seconds). */
export const HEARTBEAT_STALE_MS = 90_000;

/**
 * A run whose worker is gone is not running any more: it failed, and can be resumed. Dev web is a
 * pool whose nodes are clones (same hostname), and the worker runs beside the web process that
 * forked it, so no node can judge it by pid: only its heartbeat says it is alive. The web process
 * that forked it also records an exit as it happens.
 */
async function reconcile(orgId: string, status: DemoHistoryStatus) {
  if (status.status !== 'running') return status;
  const beat = Date.parse(status.heartbeat_at || status.started_at || '');
  if (Number.isFinite(beat) && Date.now() - beat <= HEARTBEAT_STALE_MS) return status;
  const next = { ...status, status: 'failed' as const, error: status.error || 'The history worker stopped. Resume it to continue.', finished_at: new Date().toISOString() };
  await saveStatus(orgId, next).catch(() => null);
  return next;
}

/** Node flags the worker needs (a TypeScript loader in development), without a test runner's own. */
function workerExecArgv() {
  const out: string[] = [];
  const args = process.execArgv;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (['--import', '--require', '--loader', '-r'].includes(arg)) { out.push(arg, args[++i]!); continue; }
    if (/^--(import|require|loader)=/.test(arg) || /^--experimental-/.test(arg) || /^--max-old-space-size/.test(arg)) out.push(arg);
  }
  return out;
}

export interface StartInput { /** The company demo-company set up in this request (its ids). */ company?: JsonObject; /** Retry a finished run's failed report copies and job photos (`repairableFailures`). */ repair?: boolean; profile?: string; trades?: Partial<Record<Trade, boolean>>; now?: number; wait?: boolean; concurrency?: number; /** Tests: only the first N projects. */ limit?: number }

/**
 * Turns on the apps the history writes into, then forks the worker. With `wait`, returns when
 * the worker exits (tests); otherwise at once. A run that is still going is left alone.
 */
export async function startDemoHistory(ctx: PlatformAuthContext, input: StartInput = {}) {
  const features = await ensureDemoHistoryFeatures(ctx);
  const prior = await reconcile(ctx.orgId, await readStatus(ctx.orgId));
  const repair = !!input.repair && prior.status === 'complete' && !!prior.now && repairableFailures(prior) > 0;
  if (prior.status === 'running' || (prior.status === 'complete' && !repair)) return { ...publicStatus(prior), features };
  // Resume a failed run where it stopped, relative to the same launch time; else start fresh.
  const resume = (prior.status === 'failed' || repair) && !!prior.now;
  const now = resume ? prior.now! : input.now ?? Date.now();
  const started_at = resume && prior.started_at ? prior.started_at : new Date().toISOString();
  const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const run_id = randomUUID();
  // The lease is recorded before the worker starts, so the worker never finds an older run in it.
  const lease = { status: 'running' as const, run_id, host: hostname(), heartbeat_at: new Date().toISOString(), done: resume ? prior.done : 0, total: prior.total || 0, started_at, now, profile: input.profile || '', trades: (input.trades || {}) as never, checkpoints: resume ? prior.checkpoints || {} : {}, id_scheme: resume ? prior.id_scheme || 'demo' : 'project', ...(repair ? { repairing: true, result: prior.result } : {}), ...(input.company || prior.company ? { company: (input.company || prior.company)! } : {}) };
  await saveStatus(ctx.orgId, lease);
  const child = fork(fileURLToPath(new URL(`./worker${ext}`, import.meta.url)), [JSON.stringify({ run_id, orgId: ctx.orgId, userId: ctx.userId, profile: input.profile, trades: input.trades, now, concurrency: input.concurrency ?? 6, limit: input.limit, repair })], {
    execArgv: workerExecArgv(), stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  const exited = new Promise<number>((resolve) => {
    child.once('exit', async (code) => {
      // A worker that died without recording why: say so, so the next launch resumes it.
      const status = await readStatus(ctx.orgId).catch(() => null);
      if (status?.status === 'running' && status.run_id === run_id) await saveStatus(ctx.orgId, { ...status, status: 'failed', finished_at: new Date().toISOString(), error: `The history worker exited (${code ?? 'signal'}). Resume it to continue.` }).catch(() => null);
      resolve(code ?? 1);
    });
  });
  child.unref();
  child.channel?.unref();
  if (input.wait) { await exited; return { ...(await demoHistoryStatus(ctx.orgId)), features, resumed: resume }; }
  return { status: 'running' as const, done: 0, total: 0, started_at, features, resumed: resume, repair };
}

/** Steps of a finished run that a repair retries: report copies and job photos (safe to run again). */
export function repairableFailures(status: DemoHistoryStatus) {
  const failures = ((status.result as JsonObject | undefined)?.failures || {}) as Record<string, { count?: number }>;
  return ['report', 'complete', 'photos.samples'].reduce((n, key) => n + (Number(failures[key]?.count) || 0), 0);
}

/**
 * Resumes a stopped run with what it was started with (its profile, trades, launch time and company). A finished run
 * whose report copies or job photos failed is repaired instead: those steps are retried on every project.
 */
export async function resumeDemoHistory(ctx: PlatformAuthContext) {
  const prior = await reconcile(ctx.orgId, await readStatus(ctx.orgId));
  const repair = prior.status === 'complete' && repairableFailures(prior) > 0;
  if (prior.status !== 'failed' && !repair) return { ...publicStatus(prior), resumed: false };
  return startDemoHistory(ctx, { profile: prior.profile || undefined, trades: (prior.trades || {}) as never, repair });
}
