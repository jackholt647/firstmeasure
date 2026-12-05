# Connection pooler (transaction-mode PgBouncer)

Status: **on for dev since 2026-12-05**; production is unchanged (no pool exists there and no host sets
`DATABASE_POOL_URL`). Dev: pool `fm-dev-app` on `firstmeasure-development-db` (transaction mode, size 50, the
application user), reached on the cluster's private address at port 25061 with the pool name as the database. The
application role has the three timeout defaults (30 s, 25 s, 5 min). Behind it: web and standby on both web nodes,
the platform worker, the report worker and the compatibility service. Each host has
`/etc/firstmeasure/development-pooler.env` (mode 600) loaded by a `pooler.conf` drop-in per service; node 1's
standby has the two lines in `development-web-standby.env`. Web services run `POSTGRES_POOL_MAX=20` (set in the
pooler file); standbys, workers and the compatibility service keep their earlier sizes. Measured after the switch:
the database held 23 connections in all, 16 of them the pooler's, with no 5xx.

Learned doing it: a pooler server connection opened before the `ALTER ROLE` keeps the old settings (a process then
logs `ok:false`); terminate those backends or wait for the pooler to recycle them. A node built from the current
pool image has no pooler file and connects directly. Scripts that source `development-runtime.env` stay direct,
which is intended.

Why: each Postgres connection is a server process, and connections today are nodes x workers x pool size
(`output/scaling-audit-20261204/07-infrastructure.md`, finding 1). Behind a transaction-mode pooler a process's pool
is cheap client connections; the database holds one fixed pool for everyone.

## What the application does with two addresses

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | The **direct** address, as today. Never point it at the pooler. |
| `DATABASE_POOL_URL` | The pooler's address (optional). When set, the application pool (`withPostgresClient`, `queryPostgres`, `withPostgresTransaction`, every store) connects here. |
| `POSTGRES_POOL_MAX` | Per process, as today. Behind the pooler these are client connections to it. |
| `POSTGRES_DIRECT_POOL_MAX` | Per process, default 2: short-lived direct connections for session work. Idle ones close after 5 s. Only used when `DATABASE_POOL_URL` is set. |
| `POSTGRES_POOLER_POOL_SIZE` | Read by the preflight only: the pool size chosen at the provider. |
| `POSTGRES_LISTEN_CONNECTIONS_PER_PROCESS` | Read by the preflight only, default 1: the dedicated LISTEN connection each process holds. Set 0 until that release is live. |

A transaction-mode pooler gives a different server connection to each transaction, so nothing may live on a pooled
connection between statements. What was found and what happened to it:

| Site | Session state | Now |
| --- | --- | --- |
| `platform/storage_postgres.ts` schema setup | `pg_advisory_lock` around DDL | direct connection (`withPostgresDirectClient`) |
| `internal/storage.ts` internal users setup | `pg_advisory_lock` | direct connection |
| `src/database/shared_documents.ts` setup | `pg_advisory_lock` | direct connection |
| `media-search/store.ts` schema setup | `pg_advisory_lock` | direct connection |
| `firstmeasure/project_index_postgres.ts` leader try-lock and rebuild lock | `pg_try_advisory_lock`, `pg_advisory_lock` | direct connection |
| `scripts/prepare-platform-indexes.ts` | `pg_advisory_lock`, session `SET`, `CREATE INDEX CONCURRENTLY` | direct connection (run it with `DATABASE_URL` only) |
| `platform/heartbeat_postgres.ts` | `pg_try_advisory_lock` held for the process's life | already a dedicated direct client; unchanged |
| pool startup `options` (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`) | startup parameter, which PgBouncer refuses or drops | not sent on the pooled pool; **role defaults** instead (below) |
| `platform/sql_store.ts` schema creation at first store open | `pg_advisory_xact_lock` inside a transaction, transactional DDL | stays on the pooled pool: it is transaction-scoped |
| organization copy cursor | `DECLARE ... CURSOR` inside one transaction, no `WITH HOLD` | stays: transaction-scoped |
| `LISTEN`, temporary tables, named prepared statements, `SET` without `LOCAL` on the pool | none found | - |

`withPostgresDirectClient` without `DATABASE_POOL_URL` is `withPostgresClient`: the same pool, the same options.

**Timeouts behind the pooler are role defaults**, not `SET LOCAL` (which would cost a round trip in every
transaction and would not cover single statements). The application account gets them once (step 3), every server
connection the pooler opens inherits them, and each process checks them at start: it reads the three settings through
the pool and logs `firstmeasure_database_pooler_timeouts` (`ok: false` and an error line when one is missing or 0);
`/v1/health/deep` carries the same as a warning. Direct connections of a pooled process send their own startup options
(statement timeout as configured, lock and idle-in-transaction timeouts off), so the role defaults do not cut a long
schema setup or the heartbeat connection short. Processes without `DATABASE_POOL_URL` (scripts, workers left direct)
keep sending today's options, which override the role defaults.

## Size arithmetic

The database sees: **pooler pool + every process's direct connections + whatever is not behind the pooler + reserve**.

- Per process direct: 1 LISTEN (once that release is live) + up to `POSTGRES_DIRECT_POOL_MAX` for a few seconds at
  start (schema setup). The preflight counts the worst case: `processes x (listen + direct max)`.
- Reserve: 10 (psql, migrations, the provider's own sessions).

**Dev (97 usable connections).** Processes: web 2 workers, standby 1, compatibility 2, report worker 1, platform
worker 1 = 7. Worst-case direct = 7 x (1 + 2) = 21. Pool size <= 97 - 10 - 21 = 66. **Create the pool with size 50**:
16 spare for a second and third pool node (each 2 workers: 6 more direct). Then `POSTGRES_POOL_MAX` may go up
(for example 20 per web worker) without touching the database's total: 7 processes x 20 = 140 clients sharing 50
server connections. Today the same hosts configure 43 direct connections and saw the pool run dry at 10 per worker.

**A fleet.** `pool size <= usable - reserve - processes x (listen + direct max)`. Example, a database with 800
connections and 20 web nodes x 8 workers = 160 processes, plus 6 worker processes: with `POSTGRES_DIRECT_POOL_MAX=1`
on web nodes, direct = 160 x 2 + 6 x 3 = 338, so pool <= 800 - 10 - 338 = 452; use 300 and keep the rest for growth.
The number of nodes is then limited by the LISTEN connection per process (8 per node), not by pool size: about
(800 - 10 - 300) / 16 = 30 nodes at 8 workers. Past that, fewer workers per node or one LISTEN per node.
A rolling release overlaps old and new workers on a node; they share the pooler, so only their direct connections
double, briefly.

## Steps (dev)

All of these were done on dev on 2026-12-05 (see Status). They are kept as the procedure for another environment.

1. **Create the pool.** DigitalOcean > Databases > the dev PostgreSQL cluster > **Connection Pools** > Create a
   connection pool. Name `fm-dev-app`; database: the one `DATABASE_URL` names; user: the **same** user `DATABASE_URL`
   signs in as (the preflight refuses a different one); **Mode: Transaction**; Size: **50**. Copy the pool's
   **private network** connection string from the console (the pool has its own port and uses the pool name as the
   database name). Do not paste it into chat, a commit or an issue.
2. **Ship the code** (this branch through the dev push router). No behaviour changes: no host has `DATABASE_POOL_URL`.
3. **Set the role defaults** once, signed in over the direct address as the application user (replace the name):

   ```sql
   ALTER ROLE "<application user>" SET statement_timeout = '30s';
   ALTER ROLE "<application user>" SET lock_timeout = '25s';
   ALTER ROLE "<application user>" SET idle_in_transaction_session_timeout = '5min';
   ```

   These match `POSTGRES_STATEMENT_TIMEOUT_MS`, `POSTGRES_LOCK_TIMEOUT_MS` and
   `POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS` (use the hosts' values if they differ). They change nothing for
   processes still connecting directly, which send their own. A psql session as that user gets them too:
   `SET statement_timeout = 0` there for long manual work.
4. **One process first: the web standby** (`/etc/firstmeasure/development-web-standby.env` on the dev web node). Add:

   ```
   DATABASE_POOL_URL=<the pool's private connection string>
   POSTGRES_POOLER_POOL_SIZE=50
   ```

   Restart only `firstmeasure-development-web-standby.service`. Verify (below) on port 3202. The standby takes
   traffic only during a release, so a mistake here is not visible to anyone.
5. **Then the web service**, the compatibility service and the workers, one at a time, the same two lines in each
   service's environment file, then restart that service through a release or by hand in a quiet moment. Raise
   `POSTGRES_POOL_MAX` only after every process is behind the pooler.
6. Scripts run by hand (`scripts/prepare-platform-indexes.ts`, organization copy, anything under `scripts/`) keep
   using `DATABASE_URL` only: do not export `DATABASE_POOL_URL` in a shell.

## Verify

- Start log of each process: one line `{"event":"firstmeasure_database_pooler_timeouts","ok":true,...}`. `ok:false`
  names the settings that are missing: step 3 was not applied to the user the pool signs in as.
- `curl -s http://127.0.0.1:<port>/v1/health/ready` is ok; `/v1/health/deep` has no pooler warning.
- In the database (direct, as an administrator):
  `SELECT application_name, count(*) FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1 ORDER BY 2 DESC;`
  shows the pooler's server connections (not one `firstmeasure-v1-<pid>` row per pool slot any more),
  `firstmeasure-v1-direct-<pid>` rows only for seconds after a start, and the total staying at or under
  pool size + direct connections whatever `POSTGRES_POOL_MAX` is.
- Preflight on a host (it prints checks, never addresses): `node scripts/production_preflight.mjs` reports
  `database_connection_budget`, `database_pool_url`, `database_pool_user`, `database_pool_size` and connects through
  the pool to confirm the user and the three timeouts.
- **The real-pooler test** (not yet run anywhere). From a checkout on a machine that can reach the pool, with the two
  addresses in the environment and never on the command line:
  `PGBOUNCER_TEST_URL=<pool address> PGBOUNCER_TEST_DIRECT_URL=<direct address> node tests/run-embedded-postgres.mjs tests/postgres-pooler.test.ts`
  (in `public/v1`). It runs transactions, transaction-level locks, store schema setup and every moved lock site
  through the pooler. Run it against the **dev** pool only.
- Soak: a day of normal dev use with `pg_stat_statements` and the completion log (`db_wait_ms`) from phase 1; look for
  `prepared statement ... does not exist`, `cannot ... in transaction pooling mode` or advisory lock warnings in the
  API log. None are expected; any one names a site this survey missed.

## Roll back

Remove `DATABASE_POOL_URL` (and `POSTGRES_POOLER_POOL_SIZE`) from the service's environment file and restart that
service. It connects directly again with today's options. If `POSTGRES_POOL_MAX` was raised, lower it first: direct,
every slot is a database connection again. The role defaults can stay (direct connections override them); to remove
them: `ALTER ROLE "<application user>" RESET statement_timeout;` and the same for the other two. The pool itself can
stay in the console unused, or be deleted there.

## Production

Not authorized and not prepared here. The same steps apply with the production numbers; `production_preflight.mjs`
fails a host whose pooled configuration does not fit. A production pool is a production topology change and needs
Jack's authorization and a soak on dev first.

Run `tests/postgres-pooler.test.ts` (embedded PostgreSQL runner) and `tests/production-preflight.test.mjs` for
changes here.
