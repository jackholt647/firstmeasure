import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Long document work (send, PDF, the signing review render) holds the document with a lease, not a transaction
// (documents/signing/store.ts, scaling phase 3). Runs on SQLite by default and on PostgreSQL through
// tests/run-embedded-postgres.mjs, where waiting works differently.
const url = String(process.env.TEST_POSTGRES_URL ?? "");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

test(`document work lock (${url ? "PostgreSQL" : "SQLite"})`, async (t) => {
  let root = "";
  if (url) Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, POSTGRES_POOL_MAX: "8", POSTGRES_AUTO_MIGRATE: "false", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  else {
    root = await mkdtemp(path.join(os.tmpdir(), "firstmate-document-lock-"));
    Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(root, "platform") });
  }
  const store = await import("../documents/signing/store.js");
  const database = await import("../src/database/postgres.js");
  t.after(async () => {
    await store.closeSigningStore();
    await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
    if (url) await database.closePostgresPools();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  });
  const org = `lock_${randomUUID().slice(0, 8)}`;
  const leaseRow = (doc: string) => store.signingStore().prepare("SELECT owner,expires_at FROM document_signing_leases WHERE lock_key=?").get(`${org}:${doc}`);
  const outbox = (id: string) => store.signingStore().prepare("SELECT id FROM document_signing_outbox WHERE id=?").get(id);
  const queue = (id: string) => store.signingStore().prepare("INSERT INTO document_signing_outbox(id,organization_id,package_id,event_type,payload_json,queued_at) VALUES(?,?,?,?,?,?)").run(id, org, "pkg", "test", "{}", new Date().toISOString());
  await store.signingStore().prepare("SELECT 1 AS ready").get();

  await t.test("the work runs with no transaction open; the same document's writers wait, other documents do not", async () => {
    const doc = randomUUID(), order: string[] = [], entered = gate(), release = gate();
    const work = store.withDocumentWorkLock(org, doc, async () => {
      assert.equal(store.insideSigningTransaction(), false, "no signing transaction around the work");
      assert.equal(database.insidePlatformPostgresTransaction(), false, "no database transaction around the work");
      order.push("work"); entered.open();
      await release.opened;
      await store.withSigningLock(org, doc, async () => {
        assert.equal(store.insideSigningTransaction(), true, "the grouped writes are a transaction");
        if (url) assert.equal(database.insidePlatformPostgresTransaction(), true);
        order.push("work-writes");
      });
    });
    await entered.opened;
    assert.ok(await leaseRow(doc), "the lease is recorded while the work runs");
    if (url) {
      const pool = database.postgresPoolSnapshot()!;
      assert.equal(pool.total - pool.idle, 0, "the work holds no pool connection");
    }
    let wrote = false;
    const writer = store.withSigningLock(org, doc, async () => { wrote = true; order.push("writer"); });
    const secondWork = store.withDocumentWorkLock(org, doc, async () => { order.push("second-work"); });
    await store.withSigningLock(org, randomUUID(), async () => { order.push("other-document"); });
    await pause(400);
    assert.equal(wrote, false, "a writer of the same document waits for the work to end");
    release.open();
    await Promise.all([work, writer, secondWork]);
    assert.deepEqual(order.slice(0, 3), ["work", "other-document", "work-writes"]);
    assert.deepEqual(order.slice(3).sort(), ["second-work", "writer"]);
    assert.equal(await leaseRow(doc), undefined, "the lease is gone when the work ends");
  });

  await t.test("grouped writes inside the work commit together or not at all; the work can go on after a failed group", async () => {
    const doc = randomUUID(), kept = `kept_${doc}`, lost = `lost_${doc}`;
    await store.withDocumentWorkLock(org, doc, async () => {
      await assert.rejects(store.withSigningLock(org, doc, async () => { await queue(lost); throw new Error("failed in the middle"); }), /failed in the middle/);
      await store.withSigningLock(org, doc, async () => { await queue(kept); });
    });
    assert.equal(await outbox(lost), undefined, "nothing of the failed group was recorded");
    assert.ok(await outbox(kept));
    await assert.rejects(store.withDocumentWorkLock(org, doc, async () => { throw new Error("work failed"); }), /work failed/);
    assert.equal(await leaseRow(doc), undefined, "a failed work releases the document");
  });

  await t.test("nested calls for the held document run inline", async () => {
    const doc = randomUUID();
    await store.withDocumentWorkLock(org, doc, () => store.withDocumentWorkLock(org, doc, async () => {
      assert.equal(store.insideSigningTransaction(), false);
      await store.withSigningLock(org, doc, () => store.withSigningLock(org, doc, () => store.withDocumentWorkLock(org, doc, async () => {
        assert.equal(store.insideSigningTransaction(), true, "work asked for inside a transaction stays in it");
      })));
    }));
  });

  await t.test("a dead holder's lease expires and is cleared by the next writer", async () => {
    const doc = randomUUID();
    await store.signingStore().prepare("INSERT INTO document_signing_leases(lock_key,owner,expires_at) VALUES(?,?,?)").run(`${org}:${doc}`, "dead-process", Date.now() - 1);
    let ran = false;
    await store.withSigningLock(org, doc, async () => { ran = true; });
    assert.equal(ran, true);
    assert.equal(await leaseRow(doc), undefined);
  });

  await t.test("a holder whose lease was taken over cannot write", async () => {
    const doc = randomUUID(), id = `late_${doc}`;
    await store.withDocumentWorkLock(org, doc, async () => {
      // What a waiter does once the lease has expired (its holder stopped renewing for 30 seconds).
      await store.signingStore().prepare("DELETE FROM document_signing_leases WHERE lock_key=?").run(`${org}:${doc}`);
      await assert.rejects(store.withSigningLock(org, doc, () => queue(id)), { code: "document_lock_lost" });
    });
    assert.equal(await outbox(id), undefined);
  });

  await t.test("a writer that waits too long is told the document is busy", async () => {
    const doc = randomUUID(), entered = gate(), release = gate();
    process.env.DOCUMENT_LOCK_WAIT_MS = "300";
    try {
      const work = store.withDocumentWorkLock(org, doc, async () => { entered.open(); await release.opened; });
      await entered.opened;
      await assert.rejects(store.withSigningLock(org, doc, async () => undefined), { code: "document_busy", statusCode: 409 });
      release.open(); await work;
    } finally { delete process.env.DOCUMENT_LOCK_WAIT_MS; }
  });

  await t.test("inside another transaction the work runs in it and still excludes others", { skip: !url }, async () => {
    const doc = randomUUID(), entered = gate(), release = gate();
    const outer = store.signingStore().transaction(() => store.withDocumentWorkLock(org, doc, async () => {
      assert.equal(database.insidePlatformPostgresTransaction(), true);
      entered.open(); await release.opened;
    }), `${org}:outer`);
    await entered.opened;
    assert.equal(await leaseRow(doc), undefined, "no lease: the transaction's own lock holds the document");
    let wrote = false;
    const writer = store.withSigningLock(org, doc, async () => { wrote = true; });
    await pause(300);
    assert.equal(wrote, false);
    release.open(); await outer; await writer;
    assert.equal(wrote, true);
  });
});
