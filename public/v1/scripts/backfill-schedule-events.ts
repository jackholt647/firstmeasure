/**
 * Fills the schedule event index (platform_schedule_events, platform_schedule_event_resources) from the project and
 * calendar event documents stored before it existed, then records the backfill as complete, which is what moves the
 * overlap check, the rosters, equipment bookings and the calendar range read off reading every project
 * (docs/architecture/schedule-events.md, "The event index").
 *
 * Safe on development and production data: it never changes a document, rewrites only index rows that differ from
 * their document, and can be run again. Run it after every API and worker process is on the release that writes the
 * index. PostgreSQL only; on local file storage it does nothing.
 *
 *   node --experimental-sqlite --import tsx scripts/backfill-schedule-events.ts            fill, then mark complete
 *   node --experimental-sqlite --import tsx scripts/backfill-schedule-events.ts --no-mark  fill only (a rehearsal)
 *   node --experimental-sqlite --import tsx scripts/backfill-schedule-events.ts --verify   compare only; exit 1 on any difference
 *   node --experimental-sqlite --import tsx scripts/backfill-schedule-events.ts --clear    readers go back to the documents (before a rollback)
 */
import { markScheduleIndexIncomplete, runScheduleIndexBackfill, verifyScheduleIndex } from "../scheduling/event-store.js";
import { closePostgresPools } from "../src/database/postgres.js";

const flag = (name: string) => process.argv.includes(name);
let last = 0;
try {
  if (flag("--clear")) {
    await markScheduleIndexIncomplete("backfill-schedule-events --clear");
    console.log(JSON.stringify({ ok: true, event: "schedule_event_index_cleared" }));
  } else if (flag("--verify")) {
    const result = await verifyScheduleIndex();
    console.log(JSON.stringify({ event: "schedule_event_index_verify", ...result }));
    if (!result.ok) process.exitCode = 1;
  } else {
    const result = await runScheduleIndexBackfill({
      markComplete: !flag("--no-mark"),
      onBatch: (progress) => {
        if (progress.organizations - last < 1000) return;
        last = progress.organizations;
        console.log(JSON.stringify({ event: "schedule_event_index_backfill_progress", organizations: progress.organizations, documents: progress.documents, events: progress.events, rewritten: progress.mismatched }));
      }
    });
    const { mismatched, ...rest } = result;
    console.log(JSON.stringify({ ok: true, event: "schedule_event_index_backfill", ...rest, rewritten: mismatched }));
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, event: "schedule_event_index_backfill", error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await closePostgresPools().catch(() => undefined);
}
