import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Every store points at a scratch folder before anything reads the environment.
const root = await mkdtemp(path.join(os.tmpdir(), 'demo-builder-'));
Object.assign(process.env, Object.fromEntries(['PLATFORM', 'PRICEBOOK', 'SIGNUP_SANDBOX'].map(key => [key + '_STORAGE_ROOT', path.join(root, key.toLowerCase())])));
Object.assign(process.env, { FIRSTMATE_ENV: 'test', NODE_ENV: 'test', FIRSTMEASURE_DATA_ENVIRONMENT: 'development', PLATFORM_HEARTBEAT_DISABLED: '1', FIRSTMEASURE_STORAGE_ROOT: path.join(root, 'fm') });

// docs/architecture/signup-journey.md, "Master company and copies": histories run in the demo builder, outside the
// web service, where one runs; the web process queues them.
test('a history is queued for a builder only while one beats, and each job is taken once', async () => {
  const queue = await import('../development/demo-history/builder-queue.js');
  const args = { run_id: 'r1', orgId: 'org_a', userId: 'user_a', now: 1 };
  assert.equal(await queue.builderAlive(), false, 'no builder yet: the web process forks as before');
  await queue.queueWorker(args);
  assert.deepEqual(await queue.takeJobs('b1'), [args], 'a builder takes what is waiting');
  assert.equal(await queue.builderAlive(), true, 'and is alive from its beat');
  assert.deepEqual(await queue.takeJobs('b2'), [], 'a second builder finds nothing: each job runs once');
  assert.equal(await queue.builderAlive(Date.now() + queue.BUILDER_STALE_MS + 1_000), false, 'a builder that stopped beating is gone');
  await queue.leave('b1'); await queue.leave('b2');
  assert.equal(await queue.builderAlive(), false, 'a builder that leaves says so at once');
});

test('the builder starts a worker from the release `current` names, with that release\'s environment', async (t) => {
  const { workerLocation } = await import('../development/demo-history/builder.js');
  const release = path.join(root, 'releases', 'abc123');
  await mkdir(path.join(release, 'public/v1/dist/development/demo-history'), { recursive: true });
  await writeFile(path.join(release, 'public/v1/dist/development/demo-history/worker.js'), '');
  await writeFile(path.join(release, 'release.env'), 'RELEASE_ID=platform-abc\nOTHER="x y"\n');
  const link = path.join(root, 'current');
  try { await symlink(release, link, 'junction'); } catch { t.skip('symlinks unavailable here'); return; }
  const where = workerLocation(link);
  assert.equal(where.release, 'abc123');
  assert.equal(where.cwd, path.join(release, 'public/v1'));
  assert.equal(where.env.RELEASE_ID, 'platform-abc');
  assert.equal(where.env.OTHER, 'x y');
  assert.equal(workerLocation(path.join(root, 'nowhere')).release, 'local', 'no release: its own worker');
});
