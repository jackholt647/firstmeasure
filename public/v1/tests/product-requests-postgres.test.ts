// Requests to FirstMate on PostgreSQL (docs/architecture/product-requests.md): the same counts, search, merge and undo
// as SQLite. Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/product-requests-postgres.test.ts
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import pg from "pg";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
test("staff read, count, merge and undo on PostgreSQL", { skip: databaseUrl ? false : "TEST_POSTGRES_URL is not set" }, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  await db.query("DROP SCHEMA IF EXISTS public CASCADE");
  await db.query("CREATE SCHEMA public");
  const root = await mkdtemp(path.join(os.tmpdir(), "product-requests-pg-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: root, V1_LOG_LEVEL: "error", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4" });
  try {
    (await import("../config-library/kinds/index.js")).registerAllLibraryKinds();
    await (await import("./helpers/product-request-triage.js")).checkTriage();
  } finally {
    await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
    await (await import("../src/database/postgres.js") as any).closePostgresPool?.();
    await db.end();
    await rm(root, { recursive: true, force: true });
  }
});
