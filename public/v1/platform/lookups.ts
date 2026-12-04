import { LOOKUP_VERSION, type LookupKey, type LookupRow } from "./lookup_keys.js";
import { backfillLookups, findLookups, mutatePlatformConfiguration, readPlatformConfiguration } from "./storage.js";

/**
 * Finding a record by a key that does not name its organization (docs/architecture/global-lookups.md).
 *
 * `lookupOrScan` reads the index. Until the backfill has completed, records stored before the index existed have no
 * row, so a miss falls back to the scan it replaces and says so in the log. Once the backfill is recorded as complete,
 * a miss is the answer: an unknown token costs one indexed read.
 */
const CONFIGURATION = "global_lookups";
const RECHECK_MS = 15_000;

let backfilled = false;
let checkedAt = 0;

/** Whether the backfill has completed for this version of the lookup rules. Once true it stays true for the process. */
export async function lookupsBackfilled() {
  if (backfilled) return true;
  if (Date.now() - checkedAt < RECHECK_MS) return false;
  const state = await readPlatformConfiguration(CONFIGURATION).catch(() => null);
  checkedAt = Date.now();
  backfilled = Number(state?.version || 0) >= LOOKUP_VERSION && !!state?.completed_at;
  return backfilled;
}

/**
 * `match` is given the index rows for `keys` and returns the record, checked against the stored record exactly as the
 * scan checks it, or null. `scan` is the old read of every organization; `miss` is what the scan answers when nothing
 * matches (a value, or a throw).
 */
export async function lookupOrScan<T>(options: {
  name: string;
  keys: LookupKey[];
  match: (rows: LookupRow[]) => Promise<T | null | undefined>;
  scan: () => Promise<T>;
  miss: () => T;
}): Promise<T> {
  const found = await options.match(await findLookups(options.keys));
  if (found !== null && found !== undefined) return found;
  if (await lookupsBackfilled()) return options.miss();
  const started = Date.now();
  let outcome = "error";
  try {
    const scanned = await options.scan();
    outcome = "returned";
    return scanned;
  } finally {
    console.warn(JSON.stringify({ event: "global_lookup_fallback_scan", lookup: options.name, outcome, ms: Date.now() - started,
      note: "The lookup index missed before its backfill completed, so every organization was read. Run scripts/backfill-global-lookups.ts." }));
  }
}

/**
 * Writes the rows of every record stored before the index existed, then records the backfill as complete, which is
 * what stops the fallback scans. Adds rows only, so it is safe to run on live data and to run again. Run it once every
 * API and worker process is on code that writes the index: a process on older code stores records without rows.
 */
export async function runLookupBackfill(options: { batchSize?: number; markComplete?: boolean; onBatch?: (progress: { organizations: number; records: number; rows: number }) => void } = {}) {
  const started = new Date().toISOString();
  const progress = await backfillLookups({ batchSize: options.batchSize, onBatch: options.onBatch });
  if (options.markComplete === false) return { ...progress, completed: false };
  await mutatePlatformConfiguration(CONFIGURATION, (current) => ({ ...(current || {}), version: LOOKUP_VERSION, started_at: started, completed_at: new Date().toISOString(), ...progress }));
  checkedAt = 0;
  return { ...progress, completed: true };
}

/** One organization's rows, for a store that wrote its records without the storage layer (an organization copy). */
export async function rebuildOrganizationLookups(orgId: string) {
  return backfillLookups({ organizationId: orgId });
}

export function resetLookupStateForTests() {
  backfilled = false;
  checkedAt = 0;
}
