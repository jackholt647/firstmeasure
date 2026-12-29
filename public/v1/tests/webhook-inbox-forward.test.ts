// Forward webhooks are stored and answered, then processed from the stored record (platform/webhook_inbox.ts).
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
let inbox: typeof import("../platform/webhook_inbox.js");
let store: typeof import("../messaging/communications_storage.js");
let forward: typeof import("../payments/webhooks_forward.js");
let storage: typeof import("../platform/storage.js");
let merchant: typeof import("../payments/merchant_config.js");

const WEBHOOK_SECRET_BYTES = Buffer.from("forward-inbox-webhook-secret-key");
let sequence = 0;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "webhook-inbox-forward-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  for (const key of ["PLATFORM", "MESSAGING", "CRM", "FIRSTMEASURE", "PRICEBOOK"]) process.env[`${key}_STORAGE_ROOT`] = path.join(storageRoot, key.toLowerCase());
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.V1_LOG_LEVEL = "error";
  process.env.FORWARD_WEBHOOK_SECRET = `whsec_${WEBHOOK_SECRET_BYTES.toString("base64")}`;
  process.env.FORWARD_PRIVATE_KEY = "";
  process.env.FORWARD_PUBLIC_KEY = "";
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  inbox = await import("../platform/webhook_inbox.js");
  store = await import("../messaging/communications_storage.js");
  forward = await import("../payments/webhooks_forward.js");
  storage = await import("../platform/storage.js");
  merchant = await import("../payments/merchant_config.js");
});

after(async () => {
  inbox?.setWebhookInboxProbeForTests(null);
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error: any) => { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; });
});

/** An organization with a Forward account of its own. */
async function register() {
  const suffix = `${Date.now().toString(36)}${(++sequence).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: `forward-inbox-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Forward Inbox", company: "Forward Inbox Org", organization_id: `org_fwd_inbox_${suffix}`
  } });
  assert.equal(response.statusCode, 201, response.body);
  const orgId = response.json().organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  await storage.saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, money: true }, money: { merchant_processing: true } } } }, { replace: false });
  const accountId = `acct_inbox_${suffix}`;
  await merchant.upsertMerchantConfig(orgId, { provider: "forward", forward: { account_id: accountId } }, { skipFlag: true });
  return { orgId, accountId };
}

function deliver(messageId: string, body: unknown) {
  const text = JSON.stringify(body), timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v1,${createHmac("sha256", WEBHOOK_SECRET_BYTES).update(`${messageId}.${timestamp}.${text}`).digest("base64")}`;
  return app.inject({ method: "POST", url: "/v1/payments/webhooks/forward", payload: text, headers: { "content-type": "application/json", "webhook-id": messageId, "webhook-timestamp": timestamp, "webhook-signature": signature } });
}
const inboxRow = (orgId: string, messageId: string) => store.readWebhookInboxEvent("forward", `${orgId}:${messageId}`) as Promise<any>;
const storedEvent = async (orgId: string, messageId: string) => ((await storage.readDocuments(orgId, forward.PAYMENT_PROVIDER_EVENT_COLLECTION, [messageId]))[0]?.data ?? null) as any;
const payments = async (orgId: string) => (await storage.listDocuments(orgId, "payment_transactions")).map((doc: any) => doc.data);
const paymentEvent = (accountId: string, paymentId: string) => ({ type: "v2.payment.created", data: { id: paymentId, account_id: accountId, amount: 12_500, currency: "usd", status: "created" } });
/** A record without what differs between two organizations or two runs. */
function comparable(record: any) {
  const { id, organization_id, created_at, updated_at, processor, ...rest } = record;
  return { ...rest, processor: { ...processor, provider_payment_id: "" } };
}

test("the route stores the event and answers before anything is processed; the drain then does what inline processing did", async () => {
  const { orgId, accountId } = await register();
  const account = await deliver("msg_inbox_account_1", { type: "v2.account.payouts_enabled", data: { id: accountId, payouts_enabled: true, processing_enabled: true } });
  assert.equal(account.statusCode, 200, account.body);
  assert.deepEqual(account.json(), { ok: true, received: true, type: "v2.account.payouts_enabled" });
  const payment = await deliver("msg_inbox_payment_1", paymentEvent(accountId, "pay_inbox_1"));
  assert.equal(payment.statusCode, 200, payment.body);

  // Stored, queued, not processed.
  assert.equal((await storedEvent(orgId, "msg_inbox_account_1")).processed, false);
  assert.equal((await storedEvent(orgId, "msg_inbox_payment_1")).processed, false);
  const queued = await inboxRow(orgId, "msg_inbox_payment_1");
  assert.equal(queued.processed_at, null);
  assert.deepEqual(queued.payload, { organization_id: orgId, message_id: "msg_inbox_payment_1" });
  assert.notEqual((await merchant.getMerchantConfigForOps(orgId))?.forward.payouts_enabled, true, "the account event has not been applied yet");
  assert.equal((await payments(orgId)).length, 0, "nothing is recorded inside the request");

  assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 2, failed: 0, dropped: 0 });
  const config = await merchant.getMerchantConfigForOps(orgId);
  assert.equal(config?.forward.payouts_enabled, true);
  assert.equal(config?.forward.processing_enabled, true);
  const recorded = await payments(orgId);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].kind, "provider_payment");
  assert.equal(recorded[0].status, "pending", "an unmatched processor payment is never recorded as paid");
  assert.equal(recorded[0].amount_cents, 12_500);
  const done = await storedEvent(orgId, "msg_inbox_payment_1");
  assert.equal(done.processed, true);
  assert.ok(done.processed_at);
  assert.ok((await inboxRow(orgId, "msg_inbox_payment_1")).processed_at);

  // The oracle: the same events through the inline path the route used before, in another organization.
  const other = await register();
  await forward.ingestForwardEvent(other.orgId, "msg_inline_account_1", "v2.account.payouts_enabled", { type: "v2.account.payouts_enabled", data: { id: other.accountId, payouts_enabled: true, processing_enabled: true } });
  await forward.ingestForwardEvent(other.orgId, "msg_inline_payment_1", "v2.payment.created", forward.normalizeForwardEvent(paymentEvent(other.accountId, "pay_inline_1")));
  const inlineConfig = await merchant.getMerchantConfigForOps(other.orgId);
  assert.equal(inlineConfig?.forward.payouts_enabled, config?.forward.payouts_enabled);
  assert.equal(inlineConfig?.forward.processing_enabled, config?.forward.processing_enabled);
  const inlineRecorded = await payments(other.orgId);
  assert.equal(inlineRecorded.length, 1);
  assert.deepEqual(comparable(recorded[0]), comparable(inlineRecorded[0]));
  const inlineEvent = await storedEvent(other.orgId, "msg_inline_payment_1");
  const { received_at: a, processed_at: b, id: c, svix_id: d, event: e, ...viaInbox } = done;
  const { received_at: f, processed_at: g, id: h, svix_id: i, event: j, ...viaInline } = inlineEvent;
  assert.deepEqual(viaInbox, viaInline, "the stored event record ends in the same state");
});

test("a second delivery is stored once and applied once, before and after it is processed", async () => {
  const { orgId, accountId } = await register();
  let runs = 0;
  inbox.setWebhookInboxProbeForTests((row) => { if (row.event_id.startsWith(`${orgId}:`)) runs += 1; });
  try {
    assert.deepEqual((await deliver("msg_inbox_dup_1", paymentEvent(accountId, "pay_inbox_dup"))).json(), { ok: true, received: true, type: "v2.payment.created" });
    // Sent again before it was processed: still one stored event, one queue row.
    const early = await deliver("msg_inbox_dup_1", paymentEvent(accountId, "pay_inbox_dup"));
    assert.equal(early.statusCode, 200);
    assert.deepEqual(early.json(), { ok: true, duplicate: true });
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
    // And again once it is processed.
    assert.deepEqual((await deliver("msg_inbox_dup_1", paymentEvent(accountId, "pay_inbox_dup"))).json(), { ok: true, duplicate: true });
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });
    assert.equal(runs, 1);
    assert.equal((await storage.listDocuments(orgId, forward.PAYMENT_PROVIDER_EVENT_COLLECTION)).length, 1);
    assert.equal((await payments(orgId)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("a failed attempt leaves the event pending with its attempts and error; the next attempt applies it once", async () => {
  const { orgId, accountId } = await register();
  let failures = 1;
  inbox.setWebhookInboxProbeForTests((row) => { if (row.event_id === `${orgId}:msg_inbox_fail_1` && failures-- > 0) throw new Error("database unavailable"); });
  try {
    assert.equal((await deliver("msg_inbox_fail_1", paymentEvent(accountId, "pay_inbox_fail"))).statusCode, 200, "the provider is answered whatever processing does later");
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 1, dropped: 0 });
    let row = await inboxRow(orgId, "msg_inbox_fail_1");
    assert.equal(row.processed_at, null);
    assert.equal(Number(row.attempts), 1);
    assert.equal(row.processing_error, "database unavailable");
    assert.ok(Date.parse(row.next_attempt_at) > Date.now());
    assert.equal((await storedEvent(orgId, "msg_inbox_fail_1")).processed, false);
    assert.equal((await payments(orgId)).length, 0);
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 0, dropped: 0 }, "not due again yet");

    await store.getCommunicationsDatabase().prepare("UPDATE communication_webhook_events SET next_attempt_at = ? WHERE provider = 'forward' AND event_id = ?").run(new Date(Date.now() - 1000).toISOString(), `${orgId}:msg_inbox_fail_1`);
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
    row = await inboxRow(orgId, "msg_inbox_fail_1");
    assert.ok(row.processed_at);
    assert.equal(row.processing_error, "");
    assert.equal((await storedEvent(orgId, "msg_inbox_fail_1")).processed, true);
    assert.equal((await payments(orgId)).length, 1);
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });
    assert.equal((await payments(orgId)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("Forward sending an unfinished event again makes it due at once", async () => {
  const { orgId, accountId } = await register();
  assert.equal((await deliver("msg_inbox_handler_1", paymentEvent(accountId, "pay_inbox_handler"))).statusCode, 200);
  let failures = 1;
  inbox.setWebhookInboxProbeForTests((row) => { if (row.event_id === `${orgId}:msg_inbox_handler_1` && failures-- > 0) throw new Error("first attempt fails"); });
  try {
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 1, dropped: 0 });
    assert.equal(Number((await inboxRow(orgId, "msg_inbox_handler_1")).attempts), 1);
    // Forward sends the unfinished event again: answered as a duplicate, queued again with no wait.
    const again = await deliver("msg_inbox_handler_1", paymentEvent(accountId, "pay_inbox_handler"));
    assert.deepEqual(again.json(), { ok: true, duplicate: true });
    const row = await inboxRow(orgId, "msg_inbox_handler_1");
    assert.equal(Number(row.attempts), 0);
    assert.equal(row.next_attempt_at, null);
    assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
    assert.equal((await payments(orgId)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("an event processed in-process while it waits in the inbox is not applied again by the drain", async () => {
  const { orgId, accountId } = await register();
  const event = paymentEvent(accountId, "pay_inbox_inline");
  assert.equal((await deliver("msg_inbox_both_1", event)).statusCode, 200);
  // The stored record is unprocessed, so the in-process path (the mock provider's) processes it.
  assert.deepEqual(await forward.ingestForwardEvent(orgId, "msg_inbox_both_1", "v2.payment.created", forward.normalizeForwardEvent(event)), { stored: true });
  const before = await payments(orgId);
  assert.equal(before.length, 1);
  assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 1, failed: 0, dropped: 0 }, "the row is closed");
  assert.deepEqual(await payments(orgId), before, "and nothing was written again");
});

test("two drains at once process an event once", async () => {
  const { orgId, accountId } = await register();
  let runs = 0;
  inbox.setWebhookInboxProbeForTests(async (row) => { if (row.event_id === `${orgId}:msg_inbox_race_1`) { runs += 1; await new Promise(resolve => setTimeout(resolve, 50)); } });
  try {
    assert.equal((await deliver("msg_inbox_race_1", paymentEvent(accountId, "pay_inbox_race"))).statusCode, 200);
    const results = await Promise.all([forward.drainForwardWebhookInbox(), forward.drainForwardWebhookInbox(), forward.drainForwardWebhookInbox()]);
    assert.equal(runs, 1);
    assert.equal(results.reduce((sum, result) => sum + result.processed, 0), 1);
    assert.equal((await payments(orgId)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("an unsigned request and an event for no organization store nothing", async () => {
  const unsigned = await app.inject({ method: "POST", url: "/v1/payments/webhooks/forward", payload: "{}", headers: { "content-type": "application/json", "webhook-id": "msg_inbox_unsigned", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" } });
  assert.equal(unsigned.statusCode, 401);
  const stranger = await deliver("msg_inbox_stranger", { type: "v2.account.created", data: { id: "acct_inbox_nobody" } });
  assert.deepEqual(stranger.json(), { ok: true, ignored: true, reason: "organization_unresolved" });
  assert.deepEqual(await forward.drainForwardWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });
});

test("a refused payment is never money to match, whichever notice comes first", async () => {
  const notice = (accountId: string, id: string, name: string, status: string) => forward.normalizeForwardEvent({ type: `v2.payment.${name}`, data: { id, account_id: accountId, amount: 1_025_429, currency: "usd", status } });
  for (const order of [["created", "failed"], ["failed", "created"]]) {
    const { orgId, accountId } = await register();
    for (const step of order) await forward.ingestForwardEvent(orgId, `msg_refused_${step}_${orgId}`, `v2.payment.${step}`, notice(accountId, `pay_refused_${orgId}`, step, step === "failed" ? "failed" : "processing"));
    assert.deepEqual(await payments(orgId), [], order.join(", then "));
    // One already waiting to be matched goes when the bank says no; one that was taken stays.
    await forward.ingestForwardEvent(orgId, `msg_waiting_${orgId}`, "v2.payment.created", notice(accountId, `pay_waiting_${orgId}`, "created", "pending"));
    await forward.ingestForwardEvent(orgId, `msg_taken_${orgId}`, "v2.payment.captured", notice(accountId, `pay_taken_${orgId}`, "captured", "captured"));
    assert.equal((await payments(orgId)).length, 2);
    await forward.ingestForwardEvent(orgId, `msg_waiting_no_${orgId}`, "v2.payment.failed", notice(accountId, `pay_waiting_${orgId}`, "failed", "failed"));
    assert.deepEqual((await payments(orgId)).map((row: any) => row.provider_status), ["captured"]);
  }
});
