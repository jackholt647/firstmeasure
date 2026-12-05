# Global lookups: finding a record whose organization is not known

Read this before adding a public link, a webhook route or an inbound address that names a record but not its
organization, and before adding any code that calls `listOrganizations()` to find one record.

A customer's document link, a processor webhook and a lead email carry a token or an address, not an organization.
Until December 2026 each of these read every organization's records until one matched: up to 60,000 queries for one
customer link at 30,000 companies, on routes that need no sign-in, and a wrong token always read to the end
(scaling audit 2026-12-04, findings 04 #2, 03 #9, 01 #9).

## How it works

One table, `platform_lookups`, holds a row per key:

| column | meaning |
| --- | --- |
| `kind` | what the key is (below) |
| `lookup_key` | the key: a link token's SHA-256, a processor id, an email address |
| `organization_id`, `collection`, `record_id` | the record it names |

The primary key starts with `(kind, lookup_key)`, so a lookup is one indexed read. On local file storage the same
rows are one small file per key under `lookups/`.

**Rows are written by the storage layer, in the record's own write.** `platform/lookup_keys.ts` says which keys a
stored record has. `upsertDocument`, `deleteDocument` and `saveBranchModule` compute the keys before and after and
change the rows in the same transaction. No caller writes a row, so no caller can forget to. Every write of a record
writes its current keys again, so a missing row heals the next time the record is saved.

| kind | record | key |
| --- | --- | --- |
| `document_snapshot_token` | `document_snapshots` | SHA-256 of `data.public_token` or `metadata.public_token` |
| `document_snapshot_preview` | `document_snapshots` | the read-only preview token (`documents/preview-links.ts`) |
| `proposal_snapshot_token` | `proposal_snapshots` | SHA-256 of `data.delivery.public_token` or `metadata.public_token` |
| `feedback_request_token` | `feedback_requests` | SHA-256 of `data.public_token` (links older than `pl1.` tokens) |
| `customer_portal_uuid`, `customer_portal_preview_uuid` | `customer_portals` | SHA-256 of `public_uuid`, `preview_uuid` |
| `customer_portal_guest` | `customer_portals` | each guest link's stored token hash |
| `forward_account`, `forward_application`, `forward_business` | `payment_merchant_config` | the Forward ids |
| `lead_import_address` | branch module `lead_import` | the branch's inbound address and its earlier ones |

**A row only says where to look.** Every reader loads the record the row names and checks it exactly as the old scan
did (the token still matches, the guest link is not revoked or expired, lead import is still on, and so on). A stale
row therefore finds nothing, and no access check moved: see [request security](request-security.md).

Readers call `lookupOrScan` (`platform/lookups.ts`) with the keys, the check, and the old scan.

## The backfill, and when the scans stop

Records stored before the table existed have no rows. `scripts/backfill-global-lookups.ts`
(`npm run migrate:global-lookups`) writes them: it reads organizations in batches, fetches only the fields the keys
come from, and inserts with `ON CONFLICT DO NOTHING`. It changes no record, removes nothing, and can be run again, on
development and production data alike.

When it finishes it records `{ version, completed_at }` in the platform configuration `global_lookups`.

- **Before that record exists**, a lookup that finds nothing falls back to the old scan and logs
  `global_lookup_fallback_scan` with the lookup's name. Nothing breaks while the backfill is outstanding.
- **After it**, a miss is the answer. An unknown token costs one indexed read. Each process notices within 15 seconds.

Run the backfill only once every API and worker process is on a release that writes the rows. A process on older code
stores records without rows; if the backfill were marked complete while one was still running, a link it minted
afterwards would not open until its record was next saved. `--no-mark` fills the table without ending the fallback,
for a rehearsal or to shorten the final run.

Run it again:

- after changing `lookup_keys.ts` (raise `LOOKUP_VERSION`, which puts the fallback back until the run completes);
- after changing `PLATFORM_SESSION_SECRET`, because document preview tokens are keyed with it;
- after loading records into `platform_documents` or `platform_branch_modules` with SQL instead of the storage layer.
  Copying an organization on development does this for the copy by itself (`rebuildOrganizationLookups`).

## Related reads that were also every-organization

- The organization's price book is read by its id (`listOrganizationPricebookManifests`), not picked out of every
  company's price books. An organization has exactly one, under an id made from its own.
- The hourly autopay tick asks once which organizations have enrollments (`listOrganizationIdsWithDocuments`).

## Tests

`public/v1/tests/global-lookups.test.ts`: found by the row written with the record, fallback and its log before the
backfill, the backfill and a second run, an unknown token after the backfill (one query on PostgreSQL), rows following
a changed or deleted record. It runs on local files, and on PostgreSQL through `tests/run-embedded-postgres.mjs`.
