// Telnyx webhooks are stored and answered, then processed from the stored row (platform/webhook_inbox.ts).
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { before, after } from "node:test";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";

let app: any, root: string, orgId: string;
let store: typeof import("../messaging/communications_storage.js");
let webhooks: typeof import("../messaging/telnyx_webhooks.js");
let inbox: typeof import("../platform/webhook_inbox.js");
const keys = generateKeyPairSync("ed25519");
const local = "+12065550461";
let sender = 0;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "webhook-inbox-telnyx-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", CUSTOMER_CALL_WORKER_DISABLED: "1", V1_LOG_LEVEL: "error", COMMUNICATIONS_DELIVERY_MODE: "capture" });
  for (const key of ["PLATFORM", "MESSAGING", "INTERNAL", "FIRSTMEASURE", "PRICEBOOK"]) process.env[`${key}_STORAGE_ROOT`] = path.join(root, key.toLowerCase());
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(root, "index.sqlite");
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  const { env } = await import("../src/config/env.js");
  (env as any).telnyxWebhookPublicKey = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  store = await import("../messaging/communications_storage.js");
  webhooks = await import("../messaging/telnyx_webhooks.js");
  inbox = await import("../platform/webhook_inbox.js");
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email: `inbox-telnyx-${Date.now()}@example.test`, password: "correct horse battery staple", name: "Inbox Tester", company: "Inbox Test" } });
  assert.equal(response.statusCode, 201, response.body);
  orgId = response.json().organization.id;
  await enableExpandedPlatformFixture(orgId);
  await store.claimPhoneNumberOwnership({ phone_number: local, organization_id: orgId, compliance_profile_id: "profile-inbox-test", messaging_profile_id: "messaging-profile-inbox-test", status: "active" });
});
after(async () => {
  inbox?.setWebhookInboxProbeForTests(null);
  await app?.close(); await closePlatformFixtureStores(); await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(root, { recursive: true, force: true }).catch(error => { if (!["EBUSY", "EPERM"].includes(error.code)) throw error; });
});

function inboundEvent(eventId: string, text: string) {
  sender += 1;
  return { data: { id: eventId, event_type: "message.received", occurred_at: new Date().toISOString(), payload: { id: `provider-${eventId}`, direction: "inbound", type: "SMS", from: { phone_number: `+1425970${String(1000 + sender)}` }, to: [{ phone_number: local }], text } } };
}
async function post(body: unknown) {
  const raw = JSON.stringify(body), timestamp = String(Math.floor(Date.now() / 1000));
  return app.inject({ method: "POST", url: "/v1/messaging/webhooks/telnyx", payload: raw, headers: { "content-type": "application/json", "telnyx-timestamp": timestamp, "telnyx-signature-ed25519": sign(null, Buffer.from(`${timestamp}|${raw}`), keys.privateKey).toString("base64") } });
}
const row = (eventId: string) => store.readWebhookInboxEvent("telnyx", eventId) as Promise<any>;
const inbound = async () => (await store.listMessageRecords(orgId, { direction: "inbound" })) as any[];
const byEvent = async (eventId: string) => (await inbound()).filter(message => message.source?.id === eventId);
/** What processing leaves behind, without the ids, addresses and times that differ per event. */
function shape(message: any) {
  const { id, conversation_id, created_at, updated_at, delivered_at, sender: from, source, metadata, text_body, ...rest } = message;
  for (const key of Object.keys(rest)) if (key.endsWith("_json")) delete rest[key];
  return { ...rest, sender_keys: Object.keys(from || {}).sort(), source_type: source?.type, metadata_keys: Object.keys(metadata || {}).sort(), has_text: Boolean(text_body) };
}

test("the route stores the event and answers before anything is processed; the drain then does what inline processing did", async () => {
  const response = await post(inboundEvent("inbox-a", "Is Tuesday still good?"));
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { ok: true, duplicate: false, event_id: "inbox-a", queued: true });
  const stored = await row("inbox-a");
  assert.ok(stored, "the event is stored");
  assert.equal(stored.processed_at, null);
  assert.equal(Number(stored.attempts), 0);
  assert.equal((await byEvent("inbox-a")).length, 0, "nothing was processed inside the request");

  assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
  const [viaInbox] = await byEvent("inbox-a");
  assert.ok(viaInbox, "the drain created the inbound message");
  assert.equal(viaInbox.text_body, "Is Tuesday still good?");
  assert.equal(viaInbox.status, "delivered");
  assert.ok((await row("inbox-a")).processed_at);
  const events = await store.listCommunicationEvents(orgId, viaInbox.id);
  assert.deepEqual(events.map((event: any) => event.type), ["message.received"]);

  // The oracle: the same kind of event through the inline path the route used before.
  const inline = await webhooks.acceptTelnyxWebhook(inboundEvent("inbox-inline", "Inline oracle"));
  assert.deepEqual(inline, { duplicate: false, event_id: "inbox-inline" });
  const [viaInline] = await byEvent("inbox-inline");
  assert.deepEqual(shape(viaInbox), shape(viaInline));
});

test("a second delivery of the same event is stored once and applied once", async () => {
  const event = inboundEvent("inbox-dup", "Only once");
  assert.equal((await post(event)).json().duplicate, false);
  const again = await post(event);
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().duplicate, true);
  await webhooks.drainTelnyxWebhookInbox();
  // After it is processed too.
  assert.equal((await post(event)).json().duplicate, true);
  assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });
  const messages = await byEvent("inbox-dup");
  assert.equal(messages.length, 1);
  assert.equal((await store.listCommunicationEvents(orgId, messages[0].id)).length, 1);
});

test("a failed attempt leaves the row pending with its attempts and error; a later drain applies it once", async () => {
  let failures = 1;
  inbox.setWebhookInboxProbeForTests((event) => { if (event.event_id === "inbox-fail" && failures-- > 0) throw new Error("store unavailable"); });
  try {
    assert.equal((await post(inboundEvent("inbox-fail", "Second try"))).statusCode, 200);
    assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 0, failed: 1, dropped: 0 });
    let stored = await row("inbox-fail");
    assert.equal(stored.processed_at, null);
    assert.equal(Number(stored.attempts), 1);
    assert.equal(stored.processing_error, "store unavailable");
    assert.ok(Date.parse(stored.next_attempt_at) > Date.now(), "the next attempt waits for the backoff");
    assert.equal((await byEvent("inbox-fail")).length, 0);
    // Not due yet: a drain leaves it alone.
    assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });

    await store.getCommunicationsDatabase().prepare("UPDATE communication_webhook_events SET next_attempt_at = ? WHERE provider = 'telnyx' AND event_id = ?").run(new Date(Date.now() - 1000).toISOString(), "inbox-fail");
    assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
    stored = await row("inbox-fail");
    assert.ok(stored.processed_at);
    assert.equal(stored.processing_error, "");
    assert.equal((await byEvent("inbox-fail")).length, 1);
    assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 0, failed: 0, dropped: 0 });
    assert.equal((await byEvent("inbox-fail")).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("two drains at once process an event once; a claim left by a stopped processor is taken over after its lease", async () => {
  let runs = 0;
  inbox.setWebhookInboxProbeForTests(async (event) => { if (event.event_id === "inbox-race") { runs += 1; await new Promise(resolve => setTimeout(resolve, 50)); } });
  try {
    assert.equal((await post(inboundEvent("inbox-race", "One processor"))).statusCode, 200);
    const results = await Promise.all([webhooks.drainTelnyxWebhookInbox(), webhooks.drainTelnyxWebhookInbox(), webhooks.retryPendingTelnyxWebhookEvents()]);
    assert.equal(runs, 1);
    assert.equal(results[0].processed + results[1].processed + (results[2] as number), 1);
    assert.equal((await byEvent("inbox-race")).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }

  assert.equal((await post(inboundEvent("inbox-stale", "Processor stopped"))).statusCode, 200);
  assert.ok(await store.claimWebhookInboxEvent("telnyx", "inbox-stale", "stopped-processor"));
  assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 0, failed: 0, dropped: 0 }, "a live claim is respected");
  await store.getCommunicationsDatabase().prepare("UPDATE communication_webhook_events SET processing_started_at = ? WHERE provider = 'telnyx' AND event_id = ?").run(new Date(Date.now() - 61_000).toISOString(), "inbox-stale");
  assert.deepEqual(await webhooks.drainTelnyxWebhookInbox(), { processed: 1, failed: 0, dropped: 0 });
  assert.equal((await byEvent("inbox-stale")).length, 1);
});

test("an unsigned request is refused and stores nothing", async () => {
  const raw = JSON.stringify(inboundEvent("inbox-unsigned", "No"));
  const response = await app.inject({ method: "POST", url: "/v1/messaging/webhooks/telnyx", payload: raw, headers: { "content-type": "application/json", "telnyx-timestamp": String(Math.floor(Date.now() / 1000)), "telnyx-signature-ed25519": Buffer.alloc(64).toString("base64") } });
  assert.equal(response.statusCode, 401);
  assert.equal(await row("inbox-unsigned"), null);
});
