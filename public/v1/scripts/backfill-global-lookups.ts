/**
 * Fills the lookup index (platform_lookups) for records stored before it existed, then records the backfill as
 * complete so public links, processor webhooks and lead emails stop falling back to reading every organization
 * (docs/architecture/global-lookups.md).
 *
 * Safe on development and production data: it only adds rows, never changes a record, and can be run again.
 * Run it after every API and worker process is on the release that writes the index.
 *
 *   node --experimental-sqlite --import tsx scripts/backfill-global-lookups.ts            fill, then mark complete
 *   node --experimental-sqlite --import tsx scripts/backfill-global-lookups.ts --no-mark  fill only (a rehearsal)
 */
import { runLookupBackfill } from "../platform/lookups.js";
import { closePostgresPools } from "../src/database/postgres.js";

const markComplete = !process.argv.includes("--no-mark");
let last = 0;
try {
  const result = await runLookupBackfill({
    markComplete,
    onBatch: (progress) => {
      if (progress.organizations - last < 1000) return;
      last = progress.organizations;
      console.log(JSON.stringify({ event: "global_lookup_backfill_progress", ...progress }));
    }
  });
  console.log(JSON.stringify({ ok: true, event: "global_lookup_backfill", ...result }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, event: "global_lookup_backfill", error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await closePostgresPools().catch(() => undefined);
}
