/** Development-only: the demo history's progress and resume checkpoints, in the organization's own store. */
import type { JsonObject } from '../../platform/storage.js';

export const STATUS_ID = 'development_demo_history';
const metadata = { synthetic: true, source: 'development_demo_history', version: 2 };

export interface DemoHistoryStatus {
  status: 'idle' | 'running' | 'complete' | 'failed';
  done: number; total: number; started_at: string; finished_at: string;
  /** The launch time the plan is relative to; a resumed run keeps it. */
  now?: number; pid?: number; profile?: string; trades?: JsonObject;
  /** The run's lease: which run, on which host, and when its worker last said it was alive (real time). */
  run_id?: string; host?: string; heartbeat_at?: string;
  /** The company's ids from demo-company, kept so a resumed run never sets the company up again. */
  company?: JsonObject;
  checkpoints?: Record<string, string[]>; error?: string; result?: unknown;
  /** A repair of a finished run is going (or went): `result` is the original run's, `repair_result` the repair's. */
  repairing?: boolean; repair_result?: unknown;
  /** The worker went away (a restart, a release), not the run's own failure: it is resumed by itself (`resumeStoppedDemoHistories`). */
  stopped?: boolean;
  /** How far the run had got when it was last resumed by itself, when, and how many times in a row at that point. A
   * run that made no progress since is tried again after a wait (a release may have stopped the resumed worker before
   * it finished another project), a few times, and then left for a person (`autoResumeDue`). */
  auto_resumed_at_done?: number; auto_resumed_at?: string; auto_resumes?: number;
  /** `project`: demo projects have `project_` ids; missing on runs started before (they keep `demo_` ids). */
  id_scheme?: string;
}

export async function readStatus(orgId: string): Promise<DemoHistoryStatus> {
  const { readDocument } = await import('../../platform/storage.js');
  const doc = await readDocument(orgId, 'onboarding_events', STATUS_ID).catch(() => null);
  const data = (doc?.data || {}) as JsonObject;
  return {
    ...(data as unknown as DemoHistoryStatus),
    status: (data.status as DemoHistoryStatus['status']) || 'idle',
    done: Number(data.done) || 0, total: Number(data.total) || 0,
    started_at: String(data.started_at || ''), finished_at: String(data.finished_at || '')
  };
}

// Writes go one after another, so a late progress write never lands after the final one.
let chain: Promise<unknown> = Promise.resolve();
export function saveStatus(orgId: string, data: Partial<DemoHistoryStatus>) {
  const write = chain.then(async () => {
    const { upsertDocument } = await import('../../platform/storage.js');
    await upsertDocument(orgId, 'onboarding_events', { id: STATUS_ID, data: { finished_at: '', ...data } as unknown as JsonObject, metadata }, { replace: true });
  });
  chain = write.catch(() => null);
  return write;
}

/** What a person watching is shown: no checkpoints, pid or full result. */
export function publicStatus(status: DemoHistoryStatus) {
  const result = status.result as JsonObject | undefined;
  return {
    status: status.status, done: status.done, total: status.total, started_at: status.started_at, finished_at: status.finished_at,
    ...(status.error ? { error: status.error } : {}),
    ...(status.repairing ? { repair: true } : {}),
    ...(status.repair_result ? { repair_result: { seconds: (status.repair_result as JsonObject).seconds, failures: (status.repair_result as JsonObject).failures } } : {}),
    ...(result ? { seconds: result.seconds, created: result.created, plan: result.plan, failures: result.failures, timings_ms: result.timings_ms, step_counts: result.step_counts } : {})
  };
}
