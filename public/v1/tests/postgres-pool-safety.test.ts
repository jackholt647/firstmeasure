// Scaling audit 2026-12-04 (request-path finding 8): the application pool has a lock timeout and an
// idle-in-transaction timeout, so a stuck request cannot keep a connection and its locks for good.
// The option string is checked everywhere; the behaviour runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/postgres-pool-safety.test.ts
import assert from "node:assert/strict";
import test, { after } from "node:test";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
if (databaseUrl) {
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_POOL_MAX: "2",
    POSTGRES_LOCK_TIMEOUT_MS: "400", POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: "400", POSTGRES_STATEMENT_TIMEOUT_MS: "5000"
  });
}
const postgres = await import("../src/database/postgres.js");
const requestContext = await import("../src/request_context.js");

after(async () => { await postgres.closePostgresPools(); });

test("only the application pool gets the lock and idle-in-transaction timeouts, and 0 turns either off", () => {
  const settings = { statementTimeoutMs: 30_000, lockTimeoutMs: 20_000, idleInTransactionTimeoutMs: 120_000 };
  assert.equal(postgres.postgresSessionOptions(true, settings),
    "-c statement_timeout=30000 -c lock_timeout=20000 -c idle_in_transaction_session_timeout=120000");
  assert.equal(postgres.postgresSessionOptions(false, settings), "-c statement_timeout=30000");
  assert.equal(postgres.postgresSessionOptions(true, { ...settings, lockTimeoutMs: 0 }),
    "-c statement_timeout=30000 -c idle_in_transaction_session_timeout=120000");
  assert.equal(postgres.postgresSessionOptions(true, { ...settings, lockTimeoutMs: 0, idleInTransactionTimeoutMs: 0 }), "-c statement_timeout=30000");
});

test("pooled connections carry the settings; a dedicated client keeps only the statement timeout", { skip: !databaseUrl }, async () => {
  const show = async (name: string) => String((await postgres.queryPostgres(`SHOW ${name}`)).rows[0]?.[name]);
  assert.equal(await show("lock_timeout"), "400ms");
  assert.equal(await show("idle_in_transaction_session_timeout"), "400ms");
  assert.equal(await show("statement_timeout"), "5s");
  const dedicated = postgres.createPostgresDedicatedClient("pool-safety-test");
  await dedicated.connect();
  try {
    assert.equal(String((await dedicated.query("SHOW lock_timeout")).rows[0].lock_timeout), "0");
    assert.equal(String((await dedicated.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout), "0");
    assert.equal(String((await dedicated.query("SHOW statement_timeout")).rows[0].statement_timeout), "5s");
  } finally { await dedicated.end(); }
});

test("a statement waiting on a lock fails at the lock timeout and frees its connection", { skip: !databaseUrl }, async () => {
  const holder = postgres.createPostgresDedicatedClient("pool-safety-holder");
  await holder.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(424242)");
    const started = Date.now();
    await assert.rejects(
      postgres.withPostgresTransaction((client) => client.query("SELECT pg_advisory_xact_lock(424242)")),
      (error: { code?: string }) => error.code === "55P03"
    );
    assert.ok(Date.now() - started < 3_000, "failed at the lock timeout, not the statement timeout");
    await holder.query("SELECT pg_advisory_unlock(424242)");
    // The same lock is taken at once when it is free, and the pool still works.
    await postgres.withPostgresTransaction((client) => client.query("SELECT pg_advisory_xact_lock(424242)"));
    assert.equal((await postgres.queryPostgres("SELECT 1 AS one")).rows[0]?.one, 1);
  } finally { await holder.end(); }
});

test("a transaction left idle is closed by the database; the process survives and the pool recovers", { skip: !databaseUrl }, async () => {
  const before = postgres.postgresLastAnswerAt();
  await assert.rejects(postgres.withPostgresTransaction(async (client) => {
    await client.query("SELECT 1");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    return client.query("SELECT 2");
  }));
  // A transaction that keeps working, however long in total, is untouched.
  const steps = await postgres.withPostgresTransaction(async (client) => {
    let done = 0;
    for (let step = 0; step < 6; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await client.query("SELECT 1");
      done += 1;
    }
    return done;
  });
  assert.equal(steps, 6);
  assert.equal((await postgres.queryPostgres("SELECT 3 AS three")).rows[0]?.three, 3);
  assert.ok(postgres.postgresLastAnswerAt() > before);
  const snapshot = postgres.postgresPoolSnapshot();
  assert.ok(snapshot && snapshot.max === 2 && snapshot.waiting === 0);
});

test("a request's checkouts and wait are counted on its own record", { skip: !databaseUrl }, async () => {
  const one = requestContext.runWithRequestRecord(async (record) => {
    await postgres.queryPostgres("SELECT 1");
    await Promise.all([postgres.queryPostgres("SELECT 1"), postgres.queryPostgres("SELECT 1"), postgres.queryPostgres("SELECT 1")]);
    await postgres.withPostgresTransaction(async (client) => { await client.query("SELECT 1"); await client.query("SELECT 1"); });
    return record;
  });
  const two = requestContext.runWithRequestRecord(async (record) => { await postgres.queryPostgres("SELECT 1"); return record; });
  const [first, second] = await Promise.all([one, two]);
  assert.equal(first.db_checkouts, 5, "four single queries and one transaction");
  assert.equal(second.db_checkouts, 1);
  assert.ok(first.db_wait_ms >= 0);
});
