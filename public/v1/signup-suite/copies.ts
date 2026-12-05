/**
 * Copies of the master company that are running now (docs/architecture/signup-journey.md, "Master company and copies").
 * A launch is what a person waits on and a demo history builds in the background, so while any copy runs, demo
 * histories pause between projects and nothing resumes or starts one. Kept small: the demo history's worker process
 * loads it. Development only.
 */
import { sandboxStore, type JsonObject } from "../signup-sandbox/storage.js";

/** A copy that has not said it is alive (its heartbeat, every 30 s) in this long stopped with its process. */
export const COPY_STALE_MS = 3 * 60_000;
/** Longest a demo history waits for copies: a copy takes minutes, so this only guards against a stuck record. */
const WAIT_MAX_MS = 30 * 60_000;

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** The Suite instances whose copy is running and alive. */
export async function runningCopies(now = Date.now()) {
  const ids: string[] = [];
  for (const record of await sandboxStore.listTestOrgs()) {
    const suite = object(record.suite), setup = object(suite.setup);
    if (!Object.keys(object(suite.copy)).length || setup.status !== "running") continue;
    const beat = Date.parse(String(setup.heartbeat_at || setup.started_at || ""));
    if (Number.isFinite(beat) && now - beat < COPY_STALE_MS) ids.push(String(record.id));
  }
  return ids;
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
