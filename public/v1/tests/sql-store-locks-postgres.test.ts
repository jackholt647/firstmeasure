import assert from "node:assert/strict";
import test from "node:test";

// Store transactions lock per organization, not per store (scaling audit 2026-12-04, finding 1).
// Runs through tests/run-embedded-postgres.mjs.
const url = String(process.env.TEST_POSTGRES_URL ?? "");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise the test settles by hand, to hold a transaction open for as long as it likes. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

test("store transactions lock by organization on PostgreSQL", { skip: !url }, async (t) => {
  process.env.FIRSTMATE_ENV = "test";
  process.env.FIRSTMEASURE_DATABASE_MODE = "postgres";
  process.env.DATABASE_URL = url;
  process.env.POSTGRES_POOL_MAX = "8";
  const database = await import("../src/database/postgres.js");
  const { openSqlStore, closeSqlStores, WHOLE_STORE_LOCK } = await import("../platform/sql_store.js");
  const store = openSqlStore({
    id: "lock-test", filename: "unused",
    initialize: async (db) => { await db.exec("CREATE TABLE IF NOT EXISTS lock_test_counters (organization_id TEXT PRIMARY KEY, value INTEGER NOT NULL)"); }
  });
  await store.prepare("SELECT 1 AS ready").get();

  /** Starts a transaction that reports when its body runs and stays open until released. */
  function hold(lockKey: string | undefined, body: () => Promise<unknown> = async () => undefined) {
    const entered = gate(), release = gate();
    let running = false;
    const done = store.transaction(async () => { running = true; entered.open(); await body(); await release.opened; }, lockKey);
    return { entered: entered.opened, release: release.open, done, isRunning: () => running };
  }
  /** True when the transaction's body starts within the wait; false when it is still queued on a lock. */
  async function starts(held: ReturnType<typeof hold>, waitMs = 400) {
    await Promise.race([held.entered, pause(waitMs)]);
    return held.isRunning();
  }

  try {
    await t.test("two organizations write to the same store at the same time", async () => {
      const first = hold("org-a");
      await first.entered;
      const second = hold("org-b");
      assert.equal(await starts(second), true, "org-b runs while org-a's transaction is still open");
      second.release(); await second.done;
      first.release(); await first.done;
    });

    await t.test("asking for a column that is there waits for nobody", async () => {
      const { ensureSqlColumn } = await import("../platform/sql_store.js");
      await ensureSqlColumn(store, "lock_test_counters", "note", "TEXT NOT NULL DEFAULT ''");
      const reader = hold("org-a", () => store.prepare("SELECT note FROM lock_test_counters").all());
      await reader.entered; await pause(100);
      assert.equal(await Promise.race([ensureSqlColumn(store, "lock_test_counters", "note", "TEXT NOT NULL DEFAULT ''").then(() => "done"), pause(1_500).then(() => "waiting")]), "done");
      reader.release(); await reader.done;
    });

    await t.test("writers of one organization still take turns", async () => {
      const first = hold("org-a");
      await first.entered;
      const second = hold("org-a");
      assert.equal(await starts(second), false, "the second org-a writer waits for the first");
      first.release(); await first.done;
      assert.equal(await starts(second, 5_000), true, "and runs once the first commits");
      second.release(); await second.done;
    });

    await t.test("a read-modify-write per organization loses no update, and organizations overlap", async () => {
      await store.prepare("INSERT INTO lock_test_counters (organization_id, value) VALUES (?, 0), (?, 0)").run("org-a", "org-b");
      let open = 0, mostOpen = 0;
      const bump = (orgId: string) => store.transaction(async (db) => {
        open += 1; mostOpen = Math.max(mostOpen, open);
        const row = await db.prepare("SELECT value FROM lock_test_counters WHERE organization_id=?").get(orgId);
        await pause(15);
        await db.prepare("UPDATE lock_test_counters SET value=? WHERE organization_id=?").run(Number(row!.value) + 1, orgId);
        open -= 1;
      }, orgId);
      await Promise.all(Array.from({ length: 20 }, (_, index) => bump(index % 2 ? "org-a" : "org-b")));
      const rows = await store.prepare("SELECT organization_id, value FROM lock_test_counters ORDER BY organization_id").all();
      assert.deepEqual(rows.map((row) => Number(row.value)), [10, 10], "every increment of each organization is kept");
      assert.equal(mostOpen, 2, "exactly one writer per organization at a time, both organizations at once");
    });

    await t.test("a whole-store transaction and a keyed one exclude each other, in both orders", async () => {
      const whole = hold(WHOLE_STORE_LOCK);
      await whole.entered;
      const keyed = hold("org-a");
      assert.equal(await starts(keyed), false, "a keyed writer waits for the whole-store transaction");
      whole.release(); await whole.done;
      assert.equal(await starts(keyed, 5_000), true);
      const unkeyed = hold(undefined);
      assert.equal(await starts(unkeyed), false, "a transaction with no key at the top level takes the whole store and waits for the keyed writer");
      keyed.release(); await keyed.done;
      assert.equal(await starts(unkeyed, 5_000), true);
      unkeyed.release(); await unkeyed.done;
    });

    await t.test("a process on the previous release still excludes, and is excluded by, a keyed writer", async () => {
      const pool = database.getPostgresPool();
      // The previous release took exactly these locks: the store name with no key, or name:key for keyed sites.
      for (const [oldLock, newKey] of [["platform-store:lock-test", "org-a"], ["platform-store:lock-test:org-a", "org-a"]] as const) {
        const old = await pool.connect();
        try {
          await old.query("BEGIN");
          await old.query("SELECT pg_advisory_xact_lock(hashtext($1))", [oldLock]);
          const keyed = hold(newKey);
          assert.equal(await starts(keyed), false, `${oldLock} held by old code blocks the keyed writer`);
          await old.query("COMMIT");
          assert.equal(await starts(keyed, 5_000), true);
          const blocked = old.query("BEGIN").then(() => old.query("SELECT pg_advisory_xact_lock(hashtext($1))", [oldLock]));
          let acquired = false;
          void blocked.then(() => { acquired = true; });
          await pause(400);
          assert.equal(acquired, false, `old code asking for ${oldLock} waits for the keyed writer`);
          keyed.release(); await keyed.done;
          await blocked;
          await old.query("COMMIT");
        } finally {
          old.release();
        }
      }
    });

    await t.test("a nested transaction with no key is covered by its caller's key and takes nothing more", async () => {
      const outer = hold("org-a", () => store.transaction(async (db) => { await db.prepare("SELECT 1 AS nested").get(); }));
      await outer.entered;
      await pause(100);
      const other = hold("org-b");
      assert.equal(await starts(other), true, "org-b is not held up by org-a's nested step");
      const locks = await database.queryPostgres("SELECT mode, COUNT(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND granted GROUP BY mode ORDER BY mode");
      assert.deepEqual(locks.rows, [{ mode: "ExclusiveLock", n: 2 }, { mode: "ShareLock", n: 2 }], "each open transaction holds its key and the shared store lock, nothing else");
      other.release(); await other.done;
      outer.release(); await outer.done;
    });

    await t.test("the work store: one organization's open transaction does not hold up another's writes", async () => {
      const work = await import("../work/storage.js");
      const event = (orgId: string, key: string) => work.createEventRecord({ organization_id: orgId, branch_id: "default", type: "lock.test", idempotency_key: key, payload: {} });
      await event("org-a", "warm-up");
      const entered = gate(), release = gate();
      const open = work.getWorkDatabase().transaction(async () => { entered.open(); await release.opened; }, "org-a");
      await entered.opened;
      let otherDone = false, sameDone = false;
      const other = event("org-b", "while-a-is-open").then((result) => { otherDone = true; return result; });
      const same = event("org-a", "queued-behind-a").then((result) => { sameDone = true; return result; });
      await Promise.race([other, pause(5_000)]);
      assert.equal(otherDone, true, "org-b's event is written while org-a's transaction is open");
      await pause(300);
      assert.equal(sameDone, false, "org-a's own event waits for org-a's transaction");
      release.open(); await open;
      assert.equal((await same).created, true);
      assert.equal((await other).created, true);
      // The queue claim spans organizations and has its own key: it neither waits for nor blocks an organization.
      const busy = gate(), finish = gate();
      const writer = work.getWorkDatabase().transaction(async () => { busy.open(); await finish.opened; }, "org-a");
      await busy.opened;
      const claimed = await Promise.race([work.claimNextEvent("lock-test-worker", 5, ["lock.test"]), pause(5_000).then(() => "timed out")]);
      assert.notEqual(claimed, "timed out", "the claim does not wait for an organization's open transaction");
      assert.equal((claimed as { type?: string } | null)?.type, "lock.test");
      finish.open(); await writer;
    });

    await t.test("sign-in: access defaults of one organization do not wait on another, and a seeded one takes no lock", async () => {
      const access = await import("../workforce/access.js");
      const workforce = await import("../workforce/storage.js");
      await access.initializeAccessRoles("lock-org-a");
      const entered = gate(), release = gate();
      const open = workforce.withWorkforceTransaction(async () => { entered.open(); await release.opened; }, "lock-org-a");
      await entered.opened;
      const roles = await Promise.race([access.initializeAccessRoles("lock-org-b"), pause(5_000).then(() => null)]);
      assert.ok(roles && roles.length > 0, "another organization seeds its roles while lock-org-a's transaction is open");
      release.open(); await open;
      const whole = gate(), done = gate();
      const blocker = workforce.getWorkforceDatabase().transaction(async () => { whole.open(); await done.opened; }, WHOLE_STORE_LOCK);
      await whole.opened;
      const again = await Promise.race([access.initializeAccessSchema("lock-org-b"), pause(5_000).then(() => null)]);
      assert.ok(again?.initialized, "an organization this process already seeded is checked without any lock");
      done.open(); await blocker;
    });
  } finally {
    await closeSqlStores();
    await database.closePostgresPools();
  }
});
