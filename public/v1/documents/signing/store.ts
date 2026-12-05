import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { env } from "../../src/config/env.js";
import { insidePlatformPostgresTransaction } from "../../src/database/postgres.js";
import { conflict } from "../../platform/errors.js";
import { openSqlStore, ensureSqlColumn, type SqlStore } from "../../platform/sql_store.js";
import type { SigningPackage } from "./model.js";
import { tokenHash } from "./model.js";

let store: SqlStore | undefined, filename = "";
export function signingStore(): SqlStore {
  const next = path.resolve(process.cwd(), env.platformStorageRoot, "document-signing.sqlite");
  if (store && filename === next) return store;
  filename = next;
  store = openSqlStore({ id: "document_signing", filename, schemaVersion: 6, initialize: async db => {
    await db.exec(`CREATE TABLE IF NOT EXISTS document_signing_packages (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, document_id TEXT NOT NULL, snapshot_id TEXT NOT NULL,
      status TEXT NOT NULL, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS document_signing_document ON document_signing_packages(organization_id,document_id);
      CREATE TABLE IF NOT EXISTS document_signing_invitations (
      token_hash TEXT PRIMARY KEY, package_id TEXT NOT NULL, signer_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS document_signing_outbox (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, package_id TEXT NOT NULL, event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS document_signing_receipts (
      id TEXT PRIMARY KEY, package_id TEXT NOT NULL, field_key TEXT NOT NULL, value_json TEXT NOT NULL,
      UNIQUE(package_id,field_key));`);
    await ensureSqlColumn(db,"document_signing_packages","expires_at","TEXT NOT NULL DEFAULT ''");
    await ensureSqlColumn(db,"document_signing_outbox","attempted_at","TEXT NOT NULL DEFAULT ''");
    await ensureSqlColumn(db,"document_signing_outbox","attempts","INTEGER NOT NULL DEFAULT 0");
    await ensureSqlColumn(db,"document_signing_outbox","last_error","TEXT NOT NULL DEFAULT ''");
    // When the row was queued: what it records happened then, however late it is delivered.
    await ensureSqlColumn(db,"document_signing_outbox","queued_at","TEXT NOT NULL DEFAULT ''");
    // The ledger is append-only: each entry names the hash of the one before it, and
    // UNIQUE(prev_hash) refuses a fork. Settings hold the development seal authority.
    await db.exec(`CREATE TABLE IF NOT EXISTS document_signing_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS document_signing_ledger (seq INTEGER PRIMARY KEY, organization_id TEXT NOT NULL, package_id TEXT NOT NULL, kind TEXT NOT NULL,
      subject_hash TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, prev_hash TEXT NOT NULL UNIQUE, entry_hash TEXT NOT NULL UNIQUE);
      CREATE INDEX IF NOT EXISTS document_signing_ledger_package ON document_signing_ledger(package_id);
      CREATE INDEX IF NOT EXISTS document_signing_ledger_subject ON document_signing_ledger(subject_hash);
      CREATE INDEX IF NOT EXISTS document_signing_ledger_kind ON document_signing_ledger(kind,seq);`);
    await db.exec("CREATE INDEX IF NOT EXISTS document_signing_expiry ON document_signing_packages(status,expires_at); CREATE INDEX IF NOT EXISTS document_signing_pending ON document_signing_outbox(delivered,attempted_at);");
    // One company's undelivered rows (drainSigningOutbox with an organization) and its ledger entries (organization copy).
    await db.exec("CREATE INDEX IF NOT EXISTS document_signing_outbox_org ON document_signing_outbox(organization_id,delivered,attempted_at); CREATE INDEX IF NOT EXISTS document_signing_ledger_org ON document_signing_ledger(organization_id,seq);");
    // Who is doing long work on a document (withDocumentWorkLock): a lease with an expiry, not a held transaction.
    await db.exec("CREATE TABLE IF NOT EXISTS document_signing_leases (lock_key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at BIGINT NOT NULL)");
    for (const row of await db.prepare("SELECT id,value_json FROM document_signing_packages WHERE expires_at=''").all()) {
      const pkg = JSON.parse(String(row.value_json));
      await db.prepare("UPDATE document_signing_packages SET expires_at=? WHERE id=?").run(String(pkg.expires_at || ""),String(row.id));
    }
  } });
  return store;
}
/**
 * One document's lock.
 *
 * withSigningLock is a short database transaction: everything written inside it commits or rolls back together,
 * and on PostgreSQL that includes platform records written through the same request. Nothing slow belongs in it:
 * no page render, no object storage, no email. It holds a pool connection and the document's lock until it ends.
 *
 * withDocumentWorkLock is for work that includes such steps (send, PDF, the signing review render). It holds the
 * same exclusion with a lease row instead of a transaction, so no connection is held while Chromium or the
 * network is busy. Inside it, group the writes that must land together in withSigningLock; those short
 * transactions check that the lease is still held. A lease is renewed while its holder lives and expires
 * LEASE_MS after it stops, so a dead process delays others by at most that long.
 *
 * Everyone else waits: a withSigningLock that finds another holder's lease waits for it to end (as it used to
 * wait for that holder's transaction), up to WAIT_MS, then answers document_busy.
 */
type LockScope = { tx: Map<string, string>; leases: Map<string, string> };
const lockScope = new AsyncLocalStorage<LockScope>();
const LEASE_MS = 30_000, HEARTBEAT_MS = 5_000, POLL_MS = 100;
const waitMs = () => Number(process.env.DOCUMENT_LOCK_WAIT_MS) || 60_000;
const BUSY = Symbol("busy");
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const busy = () => conflict("document_busy", "This document is being prepared. Try again in a moment.");
const heldKey = (key: string) => `${key}#held`;
function scopeWith(change: { tx?: [string, string]; lease?: [string, string] }): LockScope {
  const outer = lockScope.getStore();
  const next = { tx: new Map(outer?.tx), leases: new Map(outer?.leases) };
  if (change.tx) next.tx.set(...change.tx);
  if (change.lease) next.leases.set(...change.lease);
  return next;
}
/** Another holder's live lease on the key, or "". Call only while holding the key's lock: it clears an expired lease. */
async function foreignLease(key: string) {
  for (;;) {
    const row = await signingStore().prepare("SELECT owner,expires_at FROM document_signing_leases WHERE lock_key=?").get(key);
    if (!row) return "";
    if (Number(row.expires_at) > Date.now()) return String(row.owner);
    // Its holder stopped renewing it. If the holder renews at this very moment the delete matches nothing: look again.
    const removed = await signingStore().prepare("DELETE FROM document_signing_leases WHERE lock_key=? AND owner=? AND expires_at<=?").run(key, String(row.owner), Date.now());
    if (removed.changes) return "";
  }
}
/**
 * Runs `inside` in a transaction that holds the key's lock, once no other holder has a lease on it.
 * PostgreSQL waits inside the transaction (a lease holder's own transactions use another lock, so it is not
 * blocked, and each look sees what has been committed since). SQLite has one connection, so a waiter must leave
 * its transaction for the holder to get on; inside someone else's transaction it cannot, and answers busy.
 */
async function lockedOnceFree<T>(key: string, inside: () => Promise<T>): Promise<T> {
  const store = signingStore(), deadline = Date.now() + waitMs();
  if (store.isPostgres) return store.transaction(async () => {
    while (await foreignLease(key)) {
      if (Date.now() >= deadline) throw busy();
      await sleep(POLL_MS);
    }
    return inside();
  }, key);
  const nested = !!lockScope.getStore()?.tx.size;
  for (;;) {
    const result = await store.transaction(async () => (await foreignLease(key)) ? BUSY : { value: await inside() }, key);
    if (result !== BUSY) return (result as { value: T }).value;
    if (nested || Date.now() >= deadline) throw busy();
    await sleep(POLL_MS);
  }
}
export function withSigningLock<T>(orgId: string, documentId: string, fn: () => Promise<T>): Promise<T> {
  const key = `${orgId}:${documentId}`, scope = lockScope.getStore();
  const within = scope?.tx.get(key);
  if (within) return signingStore().transaction(fn, within);
  const owner = scope?.leases.get(key);
  if (owner) return signingStore().transaction(async () => {
    // Taking the lease row also keeps anyone from clearing it while this transaction writes.
    const kept = await signingStore().prepare("UPDATE document_signing_leases SET expires_at=? WHERE lock_key=? AND owner=?").run(Date.now() + LEASE_MS, key, owner);
    if (!kept.changes) throw conflict("document_lock_lost", "This document took too long to prepare and was released. Try again.");
    return lockScope.run(scopeWith({ tx: [key, heldKey(key)] }), fn);
  }, heldKey(key));
  return lockedOnceFree(key, () => lockScope.run(scopeWith({ tx: [key, key] }), fn));
}
/** True inside a withSigningLock transaction (any document). For tests and guards: slow work must not run here. */
export function insideSigningTransaction() {
  return !!lockScope.getStore()?.tx.size;
}
export async function withDocumentWorkLock<T>(orgId: string, documentId: string, fn: () => Promise<T>): Promise<T> {
  const key = `${orgId}:${documentId}`, scope = lockScope.getStore();
  if (scope?.tx.has(key) || scope?.leases.has(key)) return fn();
  // Called from inside a transaction (an automation step, another document's write): the lock can only be that
  // transaction's own, so the work runs in it, as it always did.
  if (scope?.tx.size || insidePlatformPostgresTransaction()) return withSigningLock(orgId, documentId, fn);
  const store = signingStore(), owner = randomUUID();
  await lockedOnceFree(key, async () => {
    await store.prepare("INSERT INTO document_signing_leases(lock_key,owner,expires_at) VALUES(?,?,?) ON CONFLICT(lock_key) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at")
      .run(key, owner, Date.now() + LEASE_MS);
  });
  const beat = setInterval(() => {
    void store.prepare("UPDATE document_signing_leases SET expires_at=? WHERE lock_key=? AND owner=?").run(Date.now() + LEASE_MS, key, owner).catch(() => undefined);
  }, HEARTBEAT_MS);
  beat.unref();
  try {
    return await lockScope.run(scopeWith({ lease: [key, owner] }), fn);
  } finally {
    clearInterval(beat);
    await store.prepare("DELETE FROM document_signing_leases WHERE lock_key=? AND owner=?").run(key, owner).catch(() => undefined);
  }
}
export async function readPackage(id: string): Promise<SigningPackage | null> {
  const row = await signingStore().prepare("SELECT value_json FROM document_signing_packages WHERE id=?").get(id);
  return row ? JSON.parse(String(row.value_json)) : null;
}
export async function packageForSnapshot(orgId: string, snapshotId: string): Promise<SigningPackage | null> {
  const row = await signingStore().prepare("SELECT value_json FROM document_signing_packages WHERE organization_id=? AND snapshot_id=? ORDER BY updated_at DESC LIMIT 1").get(orgId, snapshotId);
  return row ? JSON.parse(String(row.value_json)) : null;
}
export async function packagesForDocument(orgId: string, documentId: string): Promise<SigningPackage[]> {
  return (await signingStore().prepare("SELECT value_json FROM document_signing_packages WHERE organization_id=? AND document_id=?").all(orgId, documentId)).map(r => JSON.parse(String(r.value_json)));
}
export async function savePackage(pkg: SigningPackage) {
  await signingStore().prepare(`INSERT INTO document_signing_packages(id,organization_id,document_id,snapshot_id,status,value_json,updated_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,value_json=excluded.value_json,updated_at=excluded.updated_at,expires_at=excluded.expires_at`)
    .run(pkg.id, pkg.organization_id, pkg.document_id, pkg.snapshot_id, pkg.status, JSON.stringify(pkg), new Date().toISOString(),pkg.expires_at);
}
export async function addInvitation(raw: string, packageId: string, signerId: string) {
  await signingStore().prepare("INSERT INTO document_signing_invitations(token_hash,package_id,signer_id) VALUES(?,?,?)").run(tokenHash(raw), packageId, signerId);
}
export async function resolveSigningInvitation(raw: string) {
  const row = await signingStore().prepare("SELECT package_id,signer_id FROM document_signing_invitations WHERE token_hash=?").get(tokenHash(raw));
  if (!row) return null;
  const pkg = await readPackage(String(row.package_id));
  return pkg ? { pkg, signerId: String(row.signer_id) } : null;
}
export async function queueSigningEvent(pkg: SigningPackage, type: string, suffix: string, payload: Record<string, unknown>) {
  const id = `${pkg.id}:${type}:${suffix}`;
  await signingStore().prepare("INSERT INTO document_signing_outbox(id,organization_id,package_id,event_type,payload_json,queued_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
    .run(id, pkg.organization_id, pkg.id, type, JSON.stringify(payload), new Date().toISOString());
}
export async function readSigningSetting(key: string): Promise<unknown | null> {
  const row = await signingStore().prepare("SELECT value_json FROM document_signing_settings WHERE key=?").get(key);
  return row ? JSON.parse(String(row.value_json)) : null;
}
/** First writer wins; every caller gets the stored value. */
export async function writeSigningSettingOnce(key: string, value: unknown) {
  await signingStore().prepare("INSERT INTO document_signing_settings(key,value_json,created_at) VALUES(?,?,?) ON CONFLICT(key) DO NOTHING").run(key, JSON.stringify(value), new Date().toISOString());
  return readSigningSetting(key);
}
export async function closeSigningStore() { await store?.close(); store = undefined; filename = ""; }
