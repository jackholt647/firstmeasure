# Company cache

Every request used to rebuild its organization's data from the database: the organization record, the global
(settings) document, access roles, branches, departments, users, groups, outside companies, capability inputs and
pricing. `platform/company-cache.ts` keeps those per API process and reuses them while they are unchanged, exactly,
across any number of processes and nodes.

## How it stays exact

- **Versions.** `platform_cache_versions` holds one row per organization (`scope_id` = the organization id as
  stored) and one row, `@platform`, for platform-wide data.
- **Bumps are triggers.** Every table a cached read uses has the trigger `company_version_v1`
  (`COMPANY_VERSIONED_TABLES`). It is a deferred constraint trigger: on commit of any transaction that inserted,
  updated or deleted a counted row, it bumps the version of that row's organization (or `@platform`) in the same
  transaction. Writers do nothing; a raw SQL write, a migration or a process on older code bumps too.
- **Reads.** `companyCached(org, kind, key, load)` reads the version first, then loads, and labels the value with
  that version. A later request reuses the value only while the version is unchanged. A value can only be newer
  than its label, never older, so a reuse is always current. The next request after a commit, on any process,
  sees the new version and rebuilds.
- **Within a request.** A request reads the versions it needs once (the organization and `@platform` in one indexed
  query) and keeps them until this process finishes a write (`postgresWriteGeneration` in
  `src/database/postgres.ts`: every committed transaction, every statement outside one that is not a plain read).
  A request therefore sees its own writes.
- **When it is not used.** Outside a request (workers, jobs), inside a database transaction, in file/SQLite mode,
  and while any trigger in `COMPANY_VERSIONED_TABLES` is missing from the database (checked at first use, again
  every 10 s until present), every read goes to the database.
- Each caller gets its own copy. Failures are not kept. A 15-minute age limit is only a safety net.

## What is cached and what bumps it

| Kind (key) | Read | Bumped by writes to |
|---|---|---|
| `organization` | `readOrganization` | `platform_organizations` |
| `global` | `readGlobal` | `platform_documents` collection `global` |
| `document`, `documents`, `document_fields` | `readDocument`, `listDocuments` (`branch` only), `listDocumentFields` for the collections in `COMPANY_DOCUMENT_COLLECTIONS` (`global`, `branch`, `users`, `organization_departments`) | `platform_documents` rows of those collections |
| `organization_structure` | `resolveOrganizationStructure` | the rows above, `platform_branch_modules` id `scheduling`, the workforce and connection tables below |
| `access_roles`, `member_group_attributes` | `listAccessRoles`, a person's group defaults in `resolveAccessProfile` | `workforce_access_roles`, `resource_groups`, `resource_group_memberships` |
| `assignment_groups` | `listAssignmentGroups` | `resource_groups`, `resource_group_memberships` |
| `organization_connections` | `listOrganizationConnections` | `organization_connections`, `organization_connection_branches`, `organization_connection_capabilities` |
| `billing_account` | the billing account in `applyEntitlements` | `platform_billing_records` kind `account` |
| `configuration` (`@platform`) | `readPlatformConfiguration` (rollout targeting) | `platform_control_documents` namespace `configuration` |
| `internal_document` (`@platform`) | `readInternalDocument` for `pricing_config` (expedite pricing, commercial policy) | `internal_documents` collection `pricing_config` |

Never cached: sessions, identities (password hashes, preferences), anything per-user secret. A warm `/me` reads
the session, the identity and the version rows.

## Rules for changes

- A cached `load` may read only tables, and rows, that `COMPANY_VERSIONED_TABLES` counts. To cache a read of
  anything else, add its table there and install the trigger where the table is created (its storage layer runs
  `companyVersionTriggerSql([table])` with its schema; a SQL store bumps its `schemaVersion`). A missed trigger is a
  stale-permission bug; the cache stays off until every declared trigger exists.
- Changing what a trigger counts (a new collection, a filter) needs a new trigger name (`company_version_v2`),
  because existing databases keep the old definition.
- Do not cache large lists (whole project or user documents, price books): cache the narrow read the caller needs.
- `TRUNCATE` fires no row trigger; never truncate a counted table on a live database.
- Memory: least recently used organizations go first; `COMPANY_CACHE_MAX_ORGANIZATIONS` (2000) and
  `COMPANY_CACHE_MAX_BYTES` (256 MiB, estimated from JSON size) cap it.

Tests: `tests/company-cache-postgres.test.ts` (two processes over one database; a company with 3,000 users) and
`tests/postgres-request-usage.test.ts` (checkouts per route).
