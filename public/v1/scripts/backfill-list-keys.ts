/**
 * Writes the list keys of every organization's projects and users (docs/architecture/paged-lists.md), so the first
 * person to open a list after the release does not wait for their organization's to be written.
 *
 * Not required: a list read writes its organization's keys itself when they are missing or were made by an older
 * rule. Safe on development and production data: only the list columns of platform_documents change, never a
 * document, and it can be run again (an organization whose keys are current is one query).
 * Run it after every API and worker process is on the release that writes the keys.
 *
 *   node --experimental-sqlite --import tsx scripts/backfill-list-keys.ts
 */
import { DOCUMENT_LIST_DERIVERS } from "../platform/list-keys.js";
import { listOrganizationIdsWithDocuments, queryDocuments } from "../platform/storage.js";
import { closePostgresPools, isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";

try {
  if (!isFirstMeasurePostgresEnabled()) throw new Error("List keys exist only on PostgreSQL; the file store reads whole collections.");
  for (const collection of Object.keys(DOCUMENT_LIST_DERIVERS)) {
    const organizations = await listOrganizationIdsWithDocuments(collection);
    let listed = 0, done = 0;
    const started = Date.now();
    for (const organizationId of organizations) {
      // A count is a list read: it writes the organization's keys first when they are not current.
      listed += (await queryDocuments(organizationId, collection, { count: true, countOnly: true, includeHidden: true })).total ?? 0;
      done += 1;
      if (done % 500 === 0) console.log(JSON.stringify({ event: "list_keys_backfill_progress", collection, organizations: done, of: organizations.length }));
    }
    console.log(JSON.stringify({ ok: true, event: "list_keys_backfill", collection, organizations: organizations.length, listed, ms: Date.now() - started }));
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, event: "list_keys_backfill", error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await closePostgresPools().catch(() => undefined);
}
