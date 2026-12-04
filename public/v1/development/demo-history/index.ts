/**
 * Development-only: the demo company's eighteen months of history, as a job.
 *
 * Writing ~300 projects through the real writers takes minutes, longer than a launch
 * request should wait, so `startDemoHistory` returns at once and the work runs on in this
 * process, recording its progress in the organization (`demoHistoryStatus`). Every record
 * has a stable id and is create-only, so running it again after an interruption (a dev
 * release restarting the node) finishes what is missing and leaves the rest alone.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { Trade } from './plan.js';
import { generateDemoHistory, type HistoryResult } from './run.js';
import { ensureDemoHistoryFeatures } from './features.js';

export { generateDemoHistory } from './run.js';
export { planDemoHistory, summarizePlan, DEFAULT_PROFILE } from './plan.js';

const STATUS_ID = 'development_demo_history';
const metadata = { synthetic: true, source: 'development_demo_history', version: 1 };
const running = new Set<string>();

export interface DemoHistoryStatus { status: 'idle' | 'running' | 'complete' | 'failed'; done: number; total: number; started_at: string; finished_at: string; error?: string; result?: HistoryResult }

export async function demoHistoryStatus(orgId: string): Promise<DemoHistoryStatus> {
  const { readDocument } = await import('../../platform/storage.js');
  const doc = await readDocument(orgId, 'onboarding_events', STATUS_ID).catch(() => null);
  const data = (doc?.data || {}) as JsonObject;
  return { status: (data.status as DemoHistoryStatus['status']) || 'idle', done: Number(data.done) || 0, total: Number(data.total) || 0, started_at: String(data.started_at || ''), finished_at: String(data.finished_at || ''), ...(data.error ? { error: String(data.error) } : {}), ...(data.result ? { result: data.result as unknown as HistoryResult } : {}) };
}

async function saveStatus(orgId: string, data: JsonObject) {
  const { upsertDocument } = await import('../../platform/storage.js');
  await upsertDocument(orgId, 'onboarding_events', { id: STATUS_ID, data, metadata }, { replace: true });
}

export interface StartInput { profile?: string; trades?: Partial<Record<Trade, boolean>>; now?: number; wait?: boolean; concurrency?: number }

/**
 * Turns on the apps the history needs, then writes the history in the background (or, with
 * `wait`, before returning). A second start while one runs in this process is refused.
 */
export async function startDemoHistory(ctx: PlatformAuthContext, input: StartInput = {}) {
  if (running.has(ctx.orgId)) return { status: 'running' as const, ...(await demoHistoryStatus(ctx.orgId)) };
  const features = await ensureDemoHistoryFeatures(ctx);
  running.add(ctx.orgId);
  const started_at = new Date().toISOString();
  await saveStatus(ctx.orgId, { status: 'running', done: 0, total: 0, started_at, finished_at: '' });
  let last = 0;
  const job = generateDemoHistory(ctx, {
    profile: input.profile, trades: input.trades, now: input.now, concurrency: input.concurrency,
    onProgress: (done, total) => {
      // At most every two seconds: progress is for a person watching, not a log.
      if (done !== total && Date.now() - last < 2000) return;
      last = Date.now();
      void saveStatus(ctx.orgId, { status: 'running', done, total, started_at, finished_at: '' }).catch(() => null);
    }
  }).then(async (result) => {
    await saveStatus(ctx.orgId, { status: 'complete', done: result.created + result.skipped, total: result.created + result.skipped, started_at, finished_at: new Date().toISOString(), result: result as unknown as JsonObject });
    return result;
  }, async (error) => {
    await saveStatus(ctx.orgId, { status: 'failed', done: 0, total: 0, started_at, finished_at: new Date().toISOString(), error: String(error?.message || error).slice(0, 500) }).catch(() => null);
    throw error;
  }).finally(() => running.delete(ctx.orgId));
  if (input.wait) return { status: 'complete' as const, features, result: await job };
  job.catch((error) => console.error('Demo history failed', ctx.orgId, error));
  return { status: 'running' as const, features, started_at };
}
