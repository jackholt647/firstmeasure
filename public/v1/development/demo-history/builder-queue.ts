/**
 * Development only: the hand-off between a web process that starts a demo history and the demo builder
 * (`builder.ts`), a service of its own on each dev web node. A release restarts the web service and every process
 * it forked, so a history forked by the web process stopped at every release (80 a day on busy days) and a master
 * company never finished. Where a builder is running, the web process queues the run here instead, and the builder
 * forks the worker outside the web service, where a release does not reach it.
 *
 * State: the platform configuration document `demo_history_builder`:
 *   { jobs: [{ id, args, queued_at }], beats: { [builderId]: at } }
 * A builder takes every queued job at once (one locked write), so with two nodes each job runs once.
 */
import { randomUUID } from 'node:crypto';
import { mutatePlatformConfiguration, readPlatformConfiguration, type JsonObject } from '../../platform/storage.js';

const CONFIG = 'demo_history_builder';
/** A builder writes its beat this often, and is taken for gone when none has beaten for BUILDER_STALE_MS. */
export const BUILDER_BEAT_MS = 5_000;
export const BUILDER_STALE_MS = 30_000;
/** A job nobody took in this long is dropped: its run's lease goes stale and the sweep resumes it the old way. */
const JOB_STALE_MS = 5 * 60_000;

/** What the worker is started with (worker.ts `input`). */
export type WorkerArgs = { run_id: string; orgId: string; userId: string; profile?: string; trades?: JsonObject; now: number; concurrency?: number; limit?: number; repair?: boolean };
type Job = { id: string; args: WorkerArgs; queued_at: string };
type Doc = { jobs: Job[]; beats: Record<string, number> };

function read(raw: JsonObject | null): Doc {
  const data = (raw || {}) as JsonObject;
  const jobs = Array.isArray(data.jobs) ? (data.jobs as unknown as Job[]).filter((job) => job && job.args && job.args.orgId) : [];
  const beats = Object.fromEntries(Object.entries((data.beats || {}) as Record<string, unknown>).map(([id, at]) => [id, Number(at) || 0]));
  return { jobs, beats };
}

const mutate = (change: (doc: Doc) => void) => mutatePlatformConfiguration(CONFIG, (current) => {
  const doc = read(current);
  change(doc);
  return doc as unknown as JsonObject;
});

/** Whether some builder beat recently: then a history is queued for it rather than forked by the web process. */
export async function builderAlive(at = Date.now()) {
  if (process.env.DEMO_HISTORY_BUILDER === 'off') return false;
  const { beats } = read(await readPlatformConfiguration(CONFIG));
  return Object.values(beats).some((beat) => at - beat <= BUILDER_STALE_MS);
}

export async function queueWorker(args: WorkerArgs) {
  await mutate((doc) => { doc.jobs.push({ id: randomUUID(), args, queued_at: new Date().toISOString() }); });
}

/** The builder's beat, and every job waiting, taken in the same write. Beats of builders long gone are dropped. */
export async function takeJobs(builderId: string, at = Date.now()) {
  let taken: Job[] = [];
  await mutate((doc) => {
    doc.beats[builderId] = at;
    for (const [id, beat] of Object.entries(doc.beats)) if (at - beat > 10 * BUILDER_STALE_MS) delete doc.beats[id];
    taken = doc.jobs.filter((job) => at - Date.parse(job.queued_at) <= JOB_STALE_MS);
    doc.jobs = [];
  });
  return taken.map((job) => job.args);
}

/** A builder stopping says so, so web processes fork again at once rather than after BUILDER_STALE_MS. */
export async function leave(builderId: string) {
  await mutate((doc) => { delete doc.beats[builderId]; });
}
