/**
 * Development only: the demo builder, a service of its own on each dev web node
 * (firstmeasure-development-demo-builder, installed by tools/dev-push/host/install-demo-builder.sh).
 *
 * It takes the demo histories web processes queue (`builder-queue.ts`) and forks each one's worker (`worker.ts`)
 * from the release `current` names at that moment, so a history runs on the newest code when it starts and then
 * finishes on the code it started with, whatever is released meanwhile. Its unit stops only this process
 * (KillMode=process): restarting or updating the builder leaves running workers alone, and a release never touches
 * the builder at all. A worker that dies is found by its heartbeat (index.ts `reconcile`) and resumed by the
 * Suite's sweep as before; where no builder runs, web processes fork workers themselves as before.
 *
 * This process only queues and forks: no HTTP, no shifted clock, no queues of other organizations.
 */
process.env.DEPLOYMENT_TOPOLOGY = 'cluster';
process.env.PLATFORM_PROCESS_ROLE = 'demo_history_builder';
process.env.PLATFORM_HEARTBEAT_DISABLED = '1';
process.env.FIRSTMEASURE_JOB_WORKERS = '0';

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The release link a worker is started from; the builder's own directory where there is none (tests, a checkout). */
const RELEASE_LINK = process.env.DEMO_BUILDER_RELEASE_LINK || '/opt/firstmeasure/current';

/** Where the worker of the newest release is, with that release's own environment (its RELEASE_ID and the like). */
export function workerLocation(link = RELEASE_LINK) {
  if (existsSync(path.join(link, 'public/v1/dist/development/demo-history/worker.js'))) {
    const release = realpathSync(link);
    const env: Record<string, string> = {};
    try {
      for (const line of readFileSync(path.join(release, 'release.env'), 'utf8').split('\n')) {
        const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
        if (match) env[match[1]!] = match[2]!.replace(/^"(.*)"$/, '$1');
      }
    } catch { /* no release.env: the unit's environment stands */ }
    return { cwd: path.join(release, 'public/v1'), script: path.join(release, 'public/v1/dist/development/demo-history/worker.js'), env, release: path.basename(release) };
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  return { cwd: process.cwd(), script: path.join(here, `worker${ext}`), env: {}, release: 'local' };
}

async function main() {
  const { takeJobs, leave, BUILDER_BEAT_MS } = await import('./builder-queue.js');
  const { readStatus, saveStatus } = await import('./status.js');
  const id = `${process.env.HOSTNAME || 'builder'}:${process.pid}:${randomUUID().slice(0, 8)}`;
  let stopping = false;
  const stop = () => { stopping = true; void leave(id).catch(() => null).finally(() => process.exit(0)); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  console.log(JSON.stringify({ msg: 'Demo builder started', id }));
  while (!stopping) {
    let jobs: Awaited<ReturnType<typeof takeJobs>> = [];
    try { jobs = await takeJobs(id); }
    catch (error) { console.error('Demo builder: could not read the queue', error); }
    for (const args of jobs) {
      try {
        const where = workerLocation();
        // Detached in its own process group: the builder exiting (or restarting) leaves it running.
        const child = spawn(process.execPath, [...process.execArgv.filter((arg) => /^--experimental-/.test(arg)), where.script, JSON.stringify(args)], {
          cwd: where.cwd, env: { ...process.env, ...where.env }, stdio: ['ignore', 'inherit', 'inherit'], detached: true
        });
        console.log(JSON.stringify({ msg: 'Demo history worker started', org: args.orgId, run_id: args.run_id, release: where.release, pid: child.pid }));
        child.once('exit', async (code) => {
          // A worker that died without recording why: say so, so the sweep resumes it (as the web process did).
          const status = await readStatus(args.orgId).catch(() => null);
          if (status?.status === 'running' && status.run_id === args.run_id) await saveStatus(args.orgId, { ...status, status: 'failed', stopped: true, finished_at: new Date().toISOString(), error: `The history worker exited (${code ?? 'signal'}). Resume it to continue.` }).catch(() => null);
        });
        child.unref();
      } catch (error) {
        console.error('Demo builder: could not start a worker', args.orgId, error);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(BUILDER_BEAT_MS, 2_000)));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch((error) => { console.error('Demo builder failed', error); process.exit(1); });
}
