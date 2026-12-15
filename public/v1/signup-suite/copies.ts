/**
 * Copies of the master company that are running now (docs/architecture/signup-journey.md, "Master company and copies").
 * A launch is what a person waits on and a demo history builds in the background, so while any copy runs, demo
 * histories pause between projects and nothing resumes or starts one. Kept small: the demo history's worker process
 * loads it. Development only.
 *
 * The process working on a copy holds a PostgreSQL session advisory lock on its own direct connection for as long as
 * it works. The database lets go of it the moment that connection ends, whatever ended it (the copy finishing, a
 * release restarting the process, the host going away), so "is this copy alive" is asked of the database, from any
 * process or node, and never depends on the copy managing to write anything while it is busy. A copy whose lock is
 * free is resumed from its checkpoints (service.ts `resumeStoppedCopies`).
 */
import { sandboxStore, type JsonObject } from "../signup-sandbox/storage.js";
import { createPostgresDedicatedClient, isFirstMeasurePostgresEnabled, withPostgresDirectClient } from "../src/database/postgres.js";

/** A record this new is never judged: its copy takes its lock before the record is saved, so this is only insurance. */
export const COPY_GRACE_MS = 30_000;
/** Longest a demo history waits for copies: a copy takes minutes, so this only guards against a stuck record. */
const WAIT_MAX_MS = 30 * 60_000;

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const lockKey = (instanceId: string) => `signup-suite-copy:${instanceId}`;

/**
 * Takes the lock that says this copy is running, waiting for it, on a connection of its own (never the pool's, which
 * may be a transaction pooler). Call `release` when the copy has ended. (Tests; a copy takes it with `tryHoldCopyLock`.)
 */
export async function holdCopyLock(instanceId: string) {
  if (!isFirstMeasurePostgresEnabled()) return { release: async () => undefined };
  const client = createPostgresDedicatedClient("signup-suite-copy");
  client.on("error", () => undefined);
  await client.connect();
  try { await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey(instanceId)]); }
  catch (error) { await client.end().catch(() => undefined); throw error; }
  let released = false;
  return { release: async () => { if (!released) { released = true; await client.end().catch(() => undefined); } } };
}

/** The lock, if nobody holds it (the copy is not running anywhere); null when another process is running the copy. */
export async function tryHoldCopyLock(instanceId: string) {
  if (!isFirstMeasurePostgresEnabled()) return { release: async () => undefined };
  const client = createPostgresDedicatedClient("signup-suite-copy");
  client.on("error", () => undefined);
  await client.connect();
  let got = false;
  try { got = Boolean((await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS got", [lockKey(instanceId)])).rows[0]?.got); }
  finally { if (!got) await client.end().catch(() => undefined); }
  if (!got) return null;
  let released = false;
  return { release: async () => { if (!released) { released = true; await client.end().catch(() => undefined); } } };
}

/** Whether the copy for this instance is still running somewhere (its lock is held). */
export async function copyAlive(instanceId: string) {
  if (!isFirstMeasurePostgresEnabled()) return false;
  return withPostgresDirectClient(async (client) => {
    const got = Boolean((await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS got", [lockKey(instanceId)])).rows[0]?.got);
    if (got) await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey(instanceId)]);
    return !got;
  });
}

/** Suite instances whose record says a copy is running, with whether that copy is alive. */
export async function copyRecords(now = Date.now()) {
  const found: Array<{ id: string; org_id: string; alive: boolean; setup: JsonObject }> = [];
  for (const record of await sandboxStore.listTestOrgs()) {
    const suite = object(record.suite), setup = object(suite.setup);
    // A copy waiting for its master to finish building is not copying yet (service.ts `startWaitingCopies`).
    if (!Object.keys(object(suite.copy)).length || setup.status !== "running" || setup.waiting_for) continue;
    const started = Date.parse(String(setup.started_at || ""));
    const alive = (Number.isFinite(started) && now - started < COPY_GRACE_MS) || await copyAlive(String(record.id));
    found.push({ id: String(record.id), org_id: String(record.org_id), alive, setup });
  }
  return found;
}

/** The Suite instances whose copy is running and alive. */
export async function runningCopies(now = Date.now()) {
  return (await copyRecords(now)).filter((entry) => entry.alive).map((entry) => entry.id);
}

/** Returns once no copy is running (checked every `pollMs`), or after half an hour whatever the records say. */
export async function waitWhileCopying(options: { pollMs?: number; now?: () => number } = {}) {
  const now = options.now || Date.now;
  const started = now();
  let waited = false;
  for (;;) {
    const copies = await runningCopies(now()).catch(() => [] as string[]);
    if (!copies.length || now() - started > WAIT_MAX_MS) return waited;
    waited = true;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 10_000));
  }
}
