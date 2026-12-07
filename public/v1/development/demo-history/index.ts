/**
 * Development-only: the demo company's eighteen months of history, as a job.
 *
 * Writing ~400 projects through the real writers takes minutes, and runs on a shifted clock
 * (`clock.ts`), so it never runs in the web process: `startDemoHistory` forks `worker.ts`,
 * records that it started, and returns. The worker records progress and per-project
 * checkpoints in the organization (`demoHistoryStatus`). If the worker dies (crash, node
 * restart), starting again resumes: the same launch time, and each project picks up at its
 * next unfinished phase. On dev web nodes the demo builder (`builder.ts`) forks it instead, outside the web
 * service, so a release does not stop it.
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
  const next = { ...status, status: 'failed' as const, stopped: true, error: status.error || 'The history worker stopped. Resume it to continue.', finished_at: new Date().toISOString() };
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

export interface StartInput { /** A stopped run this process claimed (`claimStoppedDemoHistory`): resume it. */ claimed?: string; /** The company demo-company set up in this request (its ids). */ company?: JsonObject; /** Retry a finished run's failed report copies and job photos (`repairableFailures`). */ repair?: boolean; profile?: string; trades?: Partial<Record<Trade, boolean>>; now?: number; wait?: boolean; concurrency?: number; /** Tests: only the first N projects. */ limit?: number }

/**
 * Turns on the apps the history writes into, then forks the worker. With `wait`, returns when
 * the worker exits (tests); otherwise at once. A run that is still going is left alone.
 */
export async function startDemoHistory(ctx: PlatformAuthContext, input: StartInput = {}) {
  const features = await ensureDemoHistoryFeatures(ctx);
  const prior = await reconcile(ctx.orgId, await readStatus(ctx.orgId));
  const repair = !!input.repair && prior.status === 'complete' && !!prior.now && repairableFailures(prior) > 0;
  const claimed = !!input.claimed && prior.status === 'running' && prior.run_id === input.claimed;
  if (!claimed && (prior.status === 'running' || (prior.status === 'complete' && !repair))) return { ...publicStatus(prior), features };
  // Resume a failed run where it stopped, relative to the same launch time; else start fresh.
  const resume = (claimed || prior.status === 'failed' || repair) && !!prior.now;
  const now = resume ? prior.now! : input.now ?? Date.now();
  const started_at = resume && prior.started_at ? prior.started_at : new Date().toISOString();
  const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const run_id = randomUUID();
  // The lease is recorded before the worker starts, so the worker never finds an older run in it.
  const lease = { status: 'running' as const, run_id, host: hostname(), heartbeat_at: new Date().toISOString(), done: resume ? prior.done : 0, total: prior.total || 0, started_at, now, profile: input.profile || '', trades: (input.trades || {}) as never, checkpoints: resume ? prior.checkpoints || {} : {}, id_scheme: resume ? prior.id_scheme || 'demo' : 'project', ...(repair ? { repairing: true, result: prior.result } : {}), ...(claimed ? { auto_resumed_at_done: prior.auto_resumed_at_done, auto_resumed_at: prior.auto_resumed_at, auto_resumes: prior.auto_resumes } : {}), ...(input.company || prior.company ? { company: (input.company || prior.company)! } : {}) };
  await saveStatus(ctx.orgId, lease);
  const args = { run_id, orgId: ctx.orgId, userId: ctx.userId, profile: input.profile, trades: input.trades as JsonObject | undefined, now, concurrency: input.concurrency ?? 6, limit: input.limit, repair };
  // Where a demo builder runs (builder.ts), it starts the worker outside the web service, so a release does not stop it.
  if (!input.wait) {
    const { builderAlive, queueWorker } = await import('./builder-queue.js');
    if (await builderAlive().catch(() => false)) {
      await queueWorker(args);
      return { status: 'running' as const, done: 0, total: 0, started_at, features, resumed: resume, repair, builder: true };
    }
  }
  const child = fork(fileURLToPath(new URL(`./worker${ext}`, import.meta.url)), [JSON.stringify(args)], {
    execArgv: workerExecArgv(), stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  const exited = new Promise<number>((resolve) => {
    child.once('exit', async (code) => {
      // A worker that died without recording why: say so, so the next launch resumes it.
      const status = await readStatus(ctx.orgId).catch(() => null);
      if (status?.status === 'running' && status.run_id === run_id) await saveStatus(ctx.orgId, { ...status, status: 'failed', stopped: true, finished_at: new Date().toISOString(), error: `The history worker exited (${code ?? 'signal'}). Resume it to continue.` }).catch(() => null);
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

/** What a run stopped by a person says; not a "worker stopped" message, so the Suite's sweep never resumes it. */
export const STOPPED_BY_PERSON = 'Stopped from the Signup Suite. Resume it to continue.';

/**
 * Stops a running history for a person (the Suite's Stop). Its worker holds the run's lease (`run_id`) and exits
 * at its next write (every few seconds) once another run id is recorded, so this takes the lease with an id no worker
 * has, and records the run as failed and not `stopped`: the sweep leaves it, and Resume continues from its checkpoints
 * at the same launch time. A worker write already in flight can land after this one, so it is written again until the
 * worker has had time to see it.
 */
export async function stopDemoHistory(orgId: string, options: { settleMs?: number } = {}) {
  const prior = await readStatus(orgId);
  if (prior.status !== 'running') return publicStatus(prior);
  const stopped = { ...prior, status: 'failed' as const, stopped: false, run_id: `stopped_${randomUUID()}`, error: STOPPED_BY_PERSON, finished_at: new Date().toISOString() };
  await saveStatus(orgId, stopped);
  const settle = options.settleMs ?? 6_000;
  for (let i = 0; i < 2 && settle > 0; i++) {
    await new Promise(resolve => setTimeout(resolve, settle));
    const now = await readStatus(orgId);
    if (now.run_id === stopped.run_id) break;
    await saveStatus(orgId, { ...now, ...stopped, done: Math.max(now.done, stopped.done), checkpoints: now.checkpoints || stopped.checkpoints });
  }
  return publicStatus(await readStatus(orgId));
}

/**
 * A run whose worker went away rather than failing on its own: still "running" with a stale heartbeat, or marked failed
 * by the web process (or by a reader) because its worker stopped or exited. Runs stopped before `stopped` was recorded
 * are known by that message.
 */
export function isStoppedRun(status: DemoHistoryStatus) {
  if (status.status === 'running') {
    const beat = Date.parse(status.heartbeat_at || status.started_at || '');
    return !(Number.isFinite(beat) && Date.now() - beat <= HEARTBEAT_STALE_MS);
  }
  return status.status === 'failed' && (status.stopped === true || (status.stopped !== false && /^The history worker (stopped|exited)/.test(status.error || '')));
}

/** A stopped run that made no progress since it last resumed by itself is tried again this long after, this many times. */
export const AUTO_RESUME_RETRY_MS = 10 * 60_000;
export const AUTO_RESUME_TRIES = 5;

/**
 * Whether the sweep resumes a run by itself: `now`, `later` (it resumed at this point a short while ago and a release
 * may have stopped it again before it got further; tried again after AUTO_RESUME_RETRY_MS), or `never` (not stopped,
 * or it made no progress over AUTO_RESUME_TRIES resumes: left for a person).
 */
export function autoResumeDue(status: DemoHistoryStatus, at = Date.now()): 'now' | 'later' | 'never' {
  if (!isStoppedRun(status) || !status.now) return 'never';
  if (status.auto_resumed_at_done !== status.done) return 'now';
  if ((status.auto_resumes || 1) >= AUTO_RESUME_TRIES) return 'never';
  const last = Date.parse(status.auto_resumed_at || '');
  return Number.isFinite(last) && at - last < AUTO_RESUME_RETRY_MS ? 'later' : 'now';
}

/**
 * Takes a stopped run for this process, once: the status record is rewritten as a fresh lease only if no one else
 * wrote it since it was read (its revision), so when several web nodes look at once exactly one resumes it. A run that
 * made no progress since it last resumed by itself waits, and after a few tries is left for a person (`autoResumeDue`). Returns the lease's
 * run id, or nothing.
 */
export async function claimStoppedDemoHistory(orgId: string) {
  const { readDocument, upsertDocument } = await import('../../platform/storage.js');
  const { STATUS_ID } = await import('./status.js');
  const doc = await readDocument(orgId, 'onboarding_events', STATUS_ID).catch(() => null);
  if (!doc) return '';
  const status = await readStatus(orgId);
  if (autoResumeDue(status) !== 'now') return '';
  const again = status.auto_resumed_at_done === status.done;
  const claim = randomUUID();
  try {
    await upsertDocument(orgId, 'onboarding_events', { id: STATUS_ID, expected_revision: Number(doc.revision), data: { ...(doc.data as JsonObject), status: 'running', run_id: claim, host: hostname(), heartbeat_at: new Date().toISOString(), finished_at: '', error: '', stopped: false, auto_resumed_at_done: status.done, auto_resumed_at: new Date().toISOString(), auto_resumes: again ? (status.auto_resumes || 1) + 1 : 1 }, metadata: doc.metadata || {} }, { replace: true });
  } catch { return ''; } // another node took it first
  return claim;
}

/**
 * Resumes every stopped run among these organizations by itself, as their owners (`open` signs one in): a dev release
 * restarts the web service and with it every worker it forked. Development only; the manual Resume is unchanged.
 */
export async function resumeStoppedDemoHistories(orgIds: string[], open: (orgId: string) => Promise<PlatformAuthContext>) {
  const resumed: string[] = [];
  for (const orgId of orgIds) {
    const claim = await claimStoppedDemoHistory(orgId).catch(() => '');
    if (!claim) continue;
    try {
      const prior = await readStatus(orgId);
      await startDemoHistory(await open(orgId), { claimed: claim, profile: prior.profile || undefined, trades: (prior.trades || {}) as never });
      resumed.push(orgId);
    } catch (error: any) {
      // Signing in or starting failed: back to stopped; tried again after a wait, then left for a person (autoResumeDue).
      const status = await readStatus(orgId).catch(() => null);
      if (status?.run_id === claim) await saveStatus(orgId, { ...status, status: 'failed', stopped: true, finished_at: new Date().toISOString(), error: `The history could not resume by itself (${String(error?.message || error).slice(0, 200)}). Resume it to continue.` }).catch(() => null);
    }
  }
  return resumed;
}
