import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// An upload under a storage allowance is checked under the billing lock and stored outside it (scaling phase 3):
// the check reserves the bytes, so uploads cannot together pass the limit, and nothing holds the organization's
// billing lock while the file goes to storage. Runs on SQLite, and on PostgreSQL through run-embedded-postgres.mjs.
let store: typeof import("../platform-billing/storage.js"), service: typeof import("../platform-billing/service.js");
let storage: typeof import("../platform/storage.js"), caps: typeof import("../platform/capabilities.js");
let allowance: typeof import("../platform-billing/storage-allowance.js"), database: typeof import("../src/database/postgres.js");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

before(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "storage-allowance-upload-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, STRIPE_TEST_MODE: "true", STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_BASE_URL: "https://dev.1m8.ai/portal" });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  await import("../platform/capability_defs.js"); await import("../assistant/capabilities.js");
  store = await import("../platform-billing/storage.js"); service = await import("../platform-billing/service.js");
  storage = await import("../platform/storage.js"); caps = await import("../platform/capabilities.js");
  allowance = await import("../platform-billing/storage-allowance.js"); database = await import("../src/database/postgres.js");
});
after(async () => { await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores(); });

/** An organization whose plan allows `bytes` of storage and no more. */
async function limited(id: string, bytes: number) {
  await storage.createOrganization({ id, name: id });
  await caps.saveCapabilityValues(id, { "platform.expanded_access": true, "platform.free_storage_gb": 0, "platform.storage_grace_mb": 0 });
  await service.setAccount(id, true, "operator");
  const price = await service.createPrice({ product_id: "storage", name: `Storage ${id}`, capability_key: "platform.purchasable_storage", monthly_cents: 5, allowances: { storage_bytes: bytes } }, "operator");
  await service.publishPrice(price.id, "operator");
  await service.subscribe(id, price.id, `accept-${id}`, "owner");
  await service.applyEntitlements(id, { "platform.storage_limits": true, "platform.free_storage_gb": 0 });
}
const reservations = (org: string) => store.records<{ bytes: number }>(org, "storage-reservation");

test("the file is stored with no transaction open and the billing lock free", async () => {
  await limited("allowance_free_lock", 100);
  const entered = gate(), release = gate();
  let inTransaction: boolean | null = null;
  const upload = allowance.withStorageAllowance("allowance_free_lock", "media_a", 40, async () => {
    inTransaction = database.insidePlatformPostgresTransaction();
    entered.open(); await release.opened;
    return "stored";
  });
  await entered.opened;
  assert.equal(inTransaction, false, "the commit runs outside the billing transaction");
  assert.deepEqual((await reservations("allowance_free_lock")).map((r) => r.bytes), [40], "its bytes are reserved meanwhile");
  // Another writer under the same billing lock gets on while the upload is still being stored.
  let other = false;
  await Promise.race([store.billingStore().transaction(async () => { other = true; }, "allowance_free_lock"), pause(2000)]);
  assert.equal(other, true, "the organization's billing lock is not held during the upload");
  release.open();
  assert.equal(await upload, "stored");
  assert.deepEqual(await reservations("allowance_free_lock"), [], "the reservation is dropped once stored");
});

test("uploads being stored count against the limit; a failed upload gives its bytes back", async () => {
  await limited("allowance_reserved", 10);
  const entered = gate(), release = gate();
  const first = allowance.withStorageAllowance("allowance_reserved", "media_a", 6, async () => { entered.open(); await release.opened; throw new Error("storage failed"); });
  await entered.opened;
  await assert.rejects(allowance.withStorageAllowance("allowance_reserved", "media_b", 6, async () => "stored"), { code: "billing_storage_allowance" }, "6 reserved + 6 is over 10");
  assert.equal(await allowance.withStorageAllowance("allowance_reserved", "media_c", 4, async () => "stored"), "stored", "6 reserved + 4 fits");
  release.open();
  await assert.rejects(first, /storage failed/);
  assert.deepEqual(await reservations("allowance_reserved"), []);
  assert.equal(await allowance.withStorageAllowance("allowance_reserved", "media_b", 6, async () => "stored"), "stored", "the failed upload's bytes are free again");
});

test("real uploads: two at once cannot both take the last of the allowance; a replacement is credited", async () => {
  await limited("allowance_uploads", 10);
  const upload = (id: string, n: number) => storage.storeMediaUpload("allowance_uploads", { id, fileName: "fixture.txt", contentType: "text/plain", bytes: Buffer.alloc(n) });
  const result = await Promise.allSettled([upload("one", 6), upload("two", 6)]);
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((result.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code, "billing_storage_allowance");
  const media = await storage.listMedia("allowance_uploads");
  assert.equal(media.length, 1, "the refused upload stored nothing");
  await upload(String(media[0]!.id), 8);
  assert.equal((await storage.mediaStorageUsage("allowance_uploads")).used_bytes, 8);
  await assert.rejects(upload("three", 3), { code: "billing_storage_allowance" });
  assert.deepEqual(await reservations("allowance_uploads"), []);
});
