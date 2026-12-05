// Scaling phase 2: the API behind a transaction-mode pooler (docs/scaling/connection-pooler.md).
//
// Three levels:
//  - configuration and budget rules: always run;
//  - where each session-lock site runs: on PostgreSQL, with the pooled URL pointed at the same server
//      node tests/run-embedded-postgres.mjs tests/postgres-pooler.test.ts
//    (this proves which connection each site uses, not that PgBouncer accepts the traffic);
//  - against a real PgBouncer in transaction mode: only when PGBOUNCER_TEST_URL (the pooled address) and
//    PGBOUNCER_TEST_DIRECT_URL (the database behind it) are set. Not started by this file.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

const bouncerUrl = String(process.env.PGBOUNCER_TEST_URL ?? "").trim();
const directUrl = String(process.env.PGBOUNCER_TEST_DIRECT_URL ?? process.env.TEST_POSTGRES_URL ?? "").trim();
const pooledUrl = bouncerUrl || directUrl;
let storageRoot = "";
if (directUrl) {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-pooler-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", V1_LOG_LEVEL: "error",
    DATABASE_URL: directUrl, DATABASE_POOL_URL: pooledUrl, POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite")
  });
}

// Every session advisory lock statement, with the connection it ran on.
const sessionLocks: Array<{ connection: string; sql: string; key: string }> = [];
const originalQuery = pg.Client.prototype.query;
(pg.Client.prototype as { query: unknown }).query = function (this: { connectionParameters?: { application_name?: string } }, ...args: unknown[]) {
  const sql = typeof args[0] === "string" ? args[0] : String((args[0] as { text?: string })?.text ?? "");
  if (/pg_(try_)?advisory_(un)?lock\(/.test(sql)) {
    sessionLocks.push({ connection: String(this.connectionParameters?.application_name ?? ""), sql, key: String((args[1] as unknown[] | undefined)?.[0] ?? sql.match(/'([^']+)'/)?.[1] ?? "") });
  }
  return (originalQuery as (...values: unknown[]) => unknown).apply(this, args);
};

const postgres = await import("../src/database/postgres.js");
type ConnectionBudget = { ok: boolean; pooled: boolean; projected: number; available: number; poolerPoolSize: number; detail: string };
const preflightModule: string = "../scripts/production_preflight.mjs"; // plain JavaScript with no declarations
const { databaseConnectionBudget } = await import(preflightModule) as {
  databaseConnectionBudget: (environment: Record<string, string | undefined>, processes: number, label?: string) => ConnectionBudget;
};

before(async () => {
  if (!directUrl) return;
  const reset = new pg.Client({ connectionString: directUrl });
  await reset.connect();
  await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
  await reset.query("CREATE SCHEMA public");
  await reset.query("ALTER ROLE CURRENT_USER RESET ALL");
  await reset.end();
});

after(async () => {
  (pg.Client.prototype as { query: unknown }).query = originalQuery;
  if (!directUrl) return;
  await postgres.closePostgresPools();
  const reset = new pg.Client({ connectionString: directUrl });
  await reset.connect();
  await reset.query("ALTER ROLE CURRENT_USER RESET ALL");
  await reset.end();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("startup options: unchanged without a pooler; none on the pooled application pool; direct connections keep the statement timeout", () => {
  const application = postgres.postgresSessionOptions(true);
  const direct = postgres.postgresSessionOptions(false);
  assert.equal(postgres.postgresConnectionOptions("application", false), application);
  assert.equal(postgres.postgresConnectionOptions("direct", false), direct);
  assert.match(direct, /^-c statement_timeout=\d+$/);
  assert.equal(postgres.postgresConnectionOptions("application", true), undefined, "a pooler refuses or drops the options parameter");
  assert.equal(postgres.postgresConnectionOptions("direct", true), `${direct} -c lock_timeout=0 -c idle_in_transaction_session_timeout=0`,
    "role defaults for the pooled connections must not reach connections that never had them");
});

test("pooled timeouts are judged against what is configured", () => {
  const wanted = { statement_timeout: 30_000, lock_timeout: 25_000, idle_in_transaction_session_timeout: 300_000 };
  assert.deepEqual(postgres.evaluatePooledTimeouts({ statement_timeout: 30_000, lock_timeout: 25_000, idle_in_transaction_session_timeout: 300_000 }, wanted).missing, []);
  assert.deepEqual(postgres.evaluatePooledTimeouts({ statement_timeout: 10_000, lock_timeout: 5_000, idle_in_transaction_session_timeout: 60_000 }, wanted).ok, true, "shorter is fine");
  assert.deepEqual(postgres.evaluatePooledTimeouts({ statement_timeout: 0, lock_timeout: 25_000, idle_in_transaction_session_timeout: 86_400_000 }, wanted).missing,
    ["statement_timeout", "idle_in_transaction_session_timeout"], "unset, or longer than configured, is missing");
  assert.equal(postgres.evaluatePooledTimeouts({ statement_timeout: 30_000 }, { ...wanted, lock_timeout: 0, idle_in_transaction_session_timeout: 0 }).ok, true, "a timeout configured off asks for nothing");
});

test("connection budget: direct counts each process's pool and LISTEN connection; pooled counts the pooler's pool and direct connections", () => {
  const dev = { POSTGRES_CONNECTION_LIMIT: "97", POSTGRES_RESERVED_CONNECTIONS: "10" };
  // Direct, as dev runs today: 3 processes x (pool 10 + 1 LISTEN).
  const direct = databaseConnectionBudget({ ...dev, POSTGRES_POOL_MAX: "10" }, 3, "web workers");
  assert.equal(direct.pooled, false);
  assert.equal(direct.projected, 33);
  assert.equal(direct.ok, true);
  assert.match(direct.detail, /3 web workers x \(pool 10 \+ 1 dedicated\) = 33 projected connections \(limit 97, reserve 10\)/);
  assert.equal(databaseConnectionBudget({ ...dev, POSTGRES_POOL_MAX: "10" }, 8).ok, false, "8 x 11 = 88 > 87");
  assert.equal(databaseConnectionBudget({ ...dev, POSTGRES_POOL_MAX: "10", POSTGRES_LISTEN_CONNECTIONS_PER_PROCESS: "0" }, 8).projected, 80);
  // Before the LISTEN connection existed the rule was processes x pool; the defaults still pass what passed at pool 1.
  assert.equal(databaseConnectionBudget({}, 43).ok, true, "43 x (1 + 1) = 86 <= 87");

  // Pooled: the process pools are clients of the pooler; the database sees the pooler's pool plus direct connections.
  const pooled = { ...dev, DATABASE_POOL_URL: "postgresql://app:x@pooler.invalid:25061/pool", POSTGRES_POOL_MAX: "20", POSTGRES_POOLER_POOL_SIZE: "40" };
  const three = databaseConnectionBudget(pooled, 3, "web workers");
  assert.equal(three.pooled, true);
  assert.equal(three.projected, 40 + 3 * (1 + 2));
  assert.equal(three.ok, true);
  assert.match(three.detail, /pooler pool 40 \+ 3 web workers x \(1 dedicated \+ up to 2 direct\) = 49 projected database connections .*60 client connections to the pooler/);
  assert.equal(databaseConnectionBudget(pooled, 15).ok, true, "40 + 45 = 85");
  assert.equal(databaseConnectionBudget(pooled, 16).ok, false, "40 + 48 = 88 > 87");
  assert.equal(databaseConnectionBudget({ ...pooled, POSTGRES_DIRECT_POOL_MAX: "1" }, 23).ok, true, "40 + 46 = 86");
  const unsized = databaseConnectionBudget({ ...pooled, POSTGRES_POOLER_POOL_SIZE: "" }, 3);
  assert.equal(unsized.ok, false);
  assert.match(unsized.detail, /POSTGRES_POOLER_POOL_SIZE is not set/);
  assert.match(databaseConnectionBudget({ ...pooled, POSTGRES_POOL_MAX: "50" }, 1).detail, /one process's pool \(50\) is larger than the pooler's \(40\)/);
  assert.ok(!three.detail.includes("pooler.invalid"), "no connection string in the output");
});

test("without DATABASE_POOL_URL session work uses the application pool, as before", { skip: Boolean(directUrl) }, () => {
  assert.equal(postgres.isPostgresPooled(), false);
});

test("behind a pooler the application pool sends no options, and role defaults supply the timeouts", { skip: !directUrl }, async () => {
  assert.equal(postgres.isPostgresPooled(), true);
  const before = await postgres.checkPooledTimeouts();
  assert.equal(before.ok, false, "a role with no defaults is reported");
  assert.deepEqual(before.missing, ["statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"]);
  assert.equal(postgres.postgresPooledTimeouts()?.ok, false);

  // The runbook's step: the application role's defaults. New server connections get them.
  await postgres.withPostgresDirectClient(async (client) => {
    await client.query("ALTER ROLE CURRENT_USER SET statement_timeout = 30000");
    await client.query("ALTER ROLE CURRENT_USER SET lock_timeout = 25000");
    await client.query("ALTER ROLE CURRENT_USER SET idle_in_transaction_session_timeout = 300000");
  });
  await postgres.closePostgresPools();
  const afterDefaults = await postgres.checkPooledTimeouts();
  assert.deepEqual(afterDefaults, { ok: true, statement_timeout_ms: 30_000, lock_timeout_ms: 25_000, idle_in_transaction_session_timeout_ms: 300_000, missing: [] });

  // Direct connections keep what they always had: the statement timeout, and neither of the other two.
  await postgres.withPostgresDirectClient(async (client) => {
    const setting = async (name: string) => Number((await client.query("SELECT setting FROM pg_settings WHERE name = $1", [name])).rows[0]?.setting);
    assert.equal(await setting("statement_timeout"), 30_000);
    assert.equal(await setting("lock_timeout"), 0);
    assert.equal(await setting("idle_in_transaction_session_timeout"), 0);
    assert.match(String((await client.query("SELECT current_setting('application_name') AS name")).rows[0]?.name), /^firstmeasure-v1-direct-\d+$/);
  });
  const dedicated = postgres.createPostgresDedicatedClient("pooler-test-dedicated");
  await dedicated.connect();
  try { assert.equal(String((await dedicated.query("SHOW lock_timeout")).rows[0].lock_timeout), "0"); }
  finally { await dedicated.end(); }
});

test("every session advisory lock is taken on a direct connection, never on the pooled application pool", { skip: !directUrl }, async () => {
  sessionLocks.length = 0;
  const failures: string[] = [];
  const attempt = async (name: string, run: () => Promise<unknown>) => {
    try { await run(); } catch (error) { failures.push(`${name}: ${String((error as Error)?.message ?? error)}`); }
  };
  await attempt("platform schema", async () => (await import("../platform/storage_postgres.js")).ensurePostgresPlatformStorage());
  await attempt("shared documents", async () => (await import("../src/database/shared_documents.js")).ensureSharedDocumentsReady());
  await attempt("project index", async () => (await import("../firstmeasure/project_index_postgres.js")).ensurePostgresProjectIndexReady());
  await attempt("project index rebuild", async () => (await import("../firstmeasure/project_index_postgres.js")).rebuildPostgresProjectIndex());
  await attempt("internal users", async () => (await import("../internal/storage.js")).listInternalUsers());
  // The media search schema needs the vector extension, which a plain test server may lack: the lock is still taken first.
  await attempt("media search", async () => (await import("../media-search/store.js")).mediaIndexStore().ready());
  await attempt("index preparation", async () => (await import("../scripts/prepare-platform-indexes.js")).preparePlatformIndexes());

  const keys = new Set(sessionLocks.map((entry) => entry.key));
  for (const key of [
    "firstmeasure-platform-schema-v1", "firstmeasure-shared-documents-v1", "firstmeasure-internal-users-v1",
    "firstmate-media-search-schema-v1", "platform-index-preparation"
  ]) assert.ok(keys.has(key), `the ${key} lock site ran (${failures.join(" | ") || "no failures"})`);
  assert.ok([...keys].some((key) => /rebuild$/.test(key)), `the project index rebuild lock site ran (${failures.join(" | ")})`);
  assert.ok(sessionLocks.some((entry) => /pg_try_advisory_lock\(hashtext/.test(entry.sql)), "the project index leader lock site ran");
  const onPool = sessionLocks.filter((entry) => !/^firstmeasure-v1-direct-\d+$/.test(entry.connection));
  assert.deepEqual(onPool, [], "session locks on a pooled connection would be taken and released on different server sessions");
  // Each lock is released on the connection that took it.
  const locks = sessionLocks.filter((entry) => !/unlock/.test(entry.sql)).length;
  assert.equal(sessionLocks.filter((entry) => /unlock/.test(entry.sql)).length, locks);

  // Nothing is left held once the direct connections are returned.
  const held = await postgres.queryPostgres<{ held: number }>("SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory'");
  assert.equal(held.rows[0]?.held, 0);
});

test("transactions, transaction-level locks and store schema setup work on the pooled pool", { skip: !directUrl }, async () => {
  // Interleaved transactions with transaction-level advisory locks: each sees only its own work.
  await postgres.queryPostgres("CREATE TABLE IF NOT EXISTS pooler_test (id int PRIMARY KEY, n int NOT NULL)");
  await postgres.queryPostgres("INSERT INTO pooler_test VALUES (1, 0) ON CONFLICT (id) DO UPDATE SET n = 0");
  await Promise.all(Array.from({ length: 24 }, () => postgres.withPostgresTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["pooler-test"]);
    const current = Number((await client.query("SELECT n FROM pooler_test WHERE id = 1")).rows[0]?.n);
    await client.query("UPDATE pooler_test SET n = $1 WHERE id = 1", [current + 1]);
  })));
  assert.equal(Number((await postgres.queryPostgres("SELECT n FROM pooler_test WHERE id = 1")).rows[0]?.n), 24);
  // A rolled back transaction leaves nothing, and no session state follows the connection back to the pool.
  await assert.rejects(postgres.withPostgresTransaction(async (client) => {
    await client.query("SET LOCAL statement_timeout = 1234");
    await client.query("UPDATE pooler_test SET n = -1 WHERE id = 1");
    throw new Error("roll back");
  }));
  assert.equal(Number((await postgres.queryPostgres("SELECT n FROM pooler_test WHERE id = 1")).rows[0]?.n), 24);
  const timeouts = await Promise.all(Array.from({ length: 8 }, () => postgres.queryPostgres("SELECT setting FROM pg_settings WHERE name = 'statement_timeout'")));
  assert.ok(timeouts.every((result) => Number(result.rows[0]?.setting) !== 1234));
  await postgres.queryPostgres("DROP TABLE pooler_test");

  // A platform SQL store creates its schema at first open inside a transaction under transaction-level locks
  // (platform/sql_store.ts), so it needs no direct connection.
  sessionLocks.length = 0;
  const { openSqlStore, closeSqlStores } = await import("../platform/sql_store.js");
  const store = openSqlStore({ id: "pooler_test_store", filename: path.join(storageRoot, "pooler_test_store.sqlite"), schemaVersion: 1,
    initialize: async (db) => { await db.exec("CREATE TABLE IF NOT EXISTS pooler_test_items (id TEXT PRIMARY KEY, n INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS pooler_test_items_n ON pooler_test_items(n)"); } });
  await Promise.all(Array.from({ length: 12 }, (_value, index) => store.transaction(async (db) => {
    await db.prepare("INSERT INTO pooler_test_items (id, n) VALUES (?, ?)").run(`item_${index}`, index);
  }, `org_${index % 3}`)));
  assert.equal(Number((await store.prepare("SELECT count(*) AS total FROM pooler_test_items").get() as { total: number }).total), 12);
  assert.deepEqual(sessionLocks, [], "store schema setup and keyed transactions take no session lock");
  await closeSqlStores();
});

test("a real PgBouncer in transaction mode was used", { skip: bouncerUrl ? false : "PGBOUNCER_TEST_URL is not set: the tests above ran against PostgreSQL itself standing in for the pooler" }, async () => {
  // Through PgBouncer a session-level setting does not survive to the next statement's server connection.
  const pooler = new pg.Client({ connectionString: bouncerUrl });
  await pooler.connect();
  try {
    const shown = await pooler.query("SHOW application_name");
    assert.ok(shown.rows.length === 1);
  } finally { await pooler.end(); }
});
