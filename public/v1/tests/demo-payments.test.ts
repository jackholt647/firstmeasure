import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Demo organizations take payments through one shared Forward sandbox account
// (payments.md "A shared sandbox account") and get their history from dated
// simulator charges (development/demo-payments). Pinned here: readiness passes
// honestly from what Forward says about the account, the owner keeps the
// account's events, a payment event reaches the sharing organization it
// belongs to, the merchant portal is left out, and history payments, payouts,
// refunds and disputes carry their past dates through the ordinary writers.

let app: any = null;
let storageRoot = "";
const API = "https://api.sandbox.forward.test";
const SHARED = "acct_shared_demo";
const WEBHOOK_SECRET_BYTES = Buffer.from("demo-payments-test-webhook-key");
const WEBHOOK_SECRET = `whsec_${WEBHOOK_SECRET_BYTES.toString("base64")}`;
const realFetch = globalThis.fetch;
const accounts = new Map<string, any>([[SHARED, { id: SHARED, processing_enabled: true, payouts_enabled: true, status: "ACTIVE", gateway: { mid: "MOCKMID1" } }]]);

function json(status: number, body: any) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function fakeForward(url: string, init: RequestInit = {}) {
  const parsed = new URL(url);
  const method = String(init.method || "GET").toUpperCase();
  const match = parsed.pathname.match(/^\/accounts\/([^/]+)$/);
  if (method === "GET" && match) {
    const account = accounts.get(match[1]!);
    return account ? json(200, account) : json(404, { message: "no account" });
  }
  return json(404, { message: `not faked: ${method} ${parsed.pathname}` });
}

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => (app.inject as any)({
    method,
    url,
    payload,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const response = await raw(method, url, payload);
    const sessionCookie = readCookie(response.headers["set-cookie"], "fm_platform_session");
    const csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-demo-payments-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  // No background workers: the file must exit on its own under a plain `node --test`.
  process.env.FIRSTMEASURE_JOB_WORKERS = "0";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.CUSTOMER_CALL_WORKER_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.V1_LOG_LEVEL = "error";
  process.env.FORWARD_API_BASE = API;
  process.env.FORWARD_PRIVATE_KEY = "test_key_fake_private";
  process.env.FORWARD_PUBLIC_KEY = "test_pkey_fake_public";
  process.env.FORWARD_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.FORWARD_SHARED_SANDBOX_ACCOUNT_ID = SHARED;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input?.url || input);
    if (url.startsWith(API)) return fakeForward(url, init);
    return realFetch(input, init);
  }) as typeof fetch;
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  globalThis.fetch = realFetch;
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkforceDatabase } = await import("../workforce/storage.js");
  await closeWorkforceDatabase();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => null);
});

async function register(client: ReturnType<typeof createSessionClient>, label: string) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `${label}-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Demo Owner",
    company: `Demo ${label}`,
    organization_id: `org_${label}_${suffix}`
  });
  const orgId = data.organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, money: true } } } }, { replace: false });
  const projectId = `project_${label}_${suffix}`;
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: { id: projectId, title: "Demo Roof", address: "12 Elm St, Springfield, IL 62704" },
    metadata: { kind: "platform_project" }
  });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const auth = await backgroundAuthContext(orgId, String(data.user.id));
  return { orgId, projectId, auth: auth! };
}

async function signedWebhook(body: any, id: string) {
  const text = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v1,${createHmac("sha256", WEBHOOK_SECRET_BYTES).update(`${id}.${timestamp}.${text}`).digest("base64")}`;
  const response = await (app.inject as any)({
    method: "POST",
    url: "/v1/payments/webhooks/forward",
    payload: text,
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signature }
  });
  // The route stores the event and answers; processing is the inbox drain (the worker's task in a cluster).
  await (await import("../payments/webhooks_forward.js")).drainForwardWebhookInbox();
  return response;
}

async function storedEvent(orgId: string, messageId: string) {
  const { readDocument } = await import("../platform/storage.js");
  const { PAYMENT_PROVIDER_EVENT_COLLECTION } = await import("../payments/webhooks_forward.js");
  const docs = await import("../platform/storage.js").then((storage) => storage.listDocuments(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION));
  void readDocument;
  return docs.find((doc: any) => JSON.stringify(doc).includes(messageId)) || null;
}

let owner: Awaited<ReturnType<typeof register>>;
let demoA: Awaited<ReturnType<typeof register>>;
let demoB: Awaited<ReturnType<typeof register>>;

test("a demo organization connected to the shared sandbox account is ready, from what Forward says, with the merchant portal left out", async () => {
  owner = await register(createSessionClient(), "owner");
  const { upsertMerchantConfig } = await import("../payments/merchant_config.js");
  await upsertMerchantConfig(owner.orgId, {
    provider: "forward",
    forward: { business_id: "bus_owner", application_id: "aapp_owner", account_id: SHARED, boarding_status: "APPROVED", processing_enabled: true,
      processing_plan_id: "plan_owner", gateway_mid: "MID-OWNER", gateway_updated_at: "2026-09-01T00:00:00.000Z" }
  }, { skipFlag: true });

  const clientA = createSessionClient();
  demoA = await register(clientA, "demoa");
  demoB = await register(createSessionClient(), "demob");
  const { paymentsReadiness, requirePaymentsReady } = await import("../payments/readiness.js");
  assert.equal((await paymentsReadiness(demoA.orgId)).ready, false, "not ready before connecting");

  const { demoPayments } = await import("../development/demo-payments/index.js");
  const readiness = await (await demoPayments(demoA.auth)).ensureReady();
  await (await demoPayments(demoB.auth)).ensureReady();
  assert.equal(readiness.ready, true, readiness.message);
  assert.equal(readiness.provider, "forward");
  assert.equal(readiness.account_id, SHARED);
  const { provider } = await requirePaymentsReady(demoA.orgId, { rail: "card" });
  assert.equal(provider.provider, "forward", "live demo payments charge Forward's sandbox, not the simulator");

  const config = (await clientA.request("GET", `/v1/payments/organizations/${demoA.orgId}/merchant-config`)).merchant_config;
  assert.equal(config.forward.shared_account, true);
  assert.equal(config.forward.merchant_portal_hidden, true);
  assert.ok(config.forward.approval_notified_at, "no 'Payments are on' notification for an account approved before the org existed");
  // Settings › Money reads as a finished merchant: the plan and gateway the account was boarded with, card and bank on,
  // a masked account number of its own and a payout bank, never the owner's bank.
  assert.equal(config.forward.processing_plan_id, "plan_owner");
  assert.equal(config.forward.gateway_updated_at, "2026-09-01T00:00:00.000Z");
  assert.equal(config.forward.enabled_rails.card && config.forward.enabled_rails.bank, true);
  assert.match(config.forward.display.account_label, /^••••\d{4}$/);
  assert.equal(config.forward.display.plan_name, "Flat rate", "Forward does not list the owner's plan here");
  assert.equal(config.forward.display.gateway_label, "Boarded");
  assert.doesNotMatch(config.forward.display.account_label, new RegExp(SHARED));
  const banks = await clientA.request("GET", `/v1/payments/organizations/${demoA.orgId}/merchant-boarding/bank-accounts`);
  assert.equal(banks.count, 1);
  assert.equal(banks.bank_accounts[0].last4, config.forward.display.bank_last4);
  assert.equal(banks.bank_accounts[0].bank_name, "Checking");
  assert.equal(banks.bank_accounts[0].status, "VERIFIED");
  const login = await clientA.raw("POST", `/v1/payments/organizations/${demoA.orgId}/merchant-portal/login-url`, {});
  assert.equal(login.statusCode, 400);
  assert.match(login.body, /merchant_portal_unavailable/);

  // An organization with its own boarding is never moved onto the shared account.
  const { connectSharedSandboxAccount } = await import("../payments/shared_sandbox.js");
  await assert.rejects(connectSharedSandboxAccount(owner.orgId), /owns the shared sandbox account|own merchant application/);
});

test("a shared account refuses to connect while Forward has processing off", async () => {
  const { connectSharedSandboxAccount } = await import("../payments/shared_sandbox.js");
  const other = await register(createSessionClient(), "paused");
  accounts.get(SHARED).processing_enabled = false;
  try {
    await assert.rejects(connectSharedSandboxAccount(other.orgId), /processing off/);
  } finally {
    accounts.get(SHARED).processing_enabled = true;
  }
});

test("on a shared account, account events stay with the owner and a payment event reaches the organization it names or refers to", async () => {
  const accountEvent = await signedWebhook({ type: "v2.account.updated", data: { id: SHARED, processing_enabled: true } }, "msg_demo_account_1");
  assert.equal(accountEvent.statusCode, 200, accountEvent.body);
  assert.ok(await storedEvent(owner.orgId, "msg_demo_account_1"), "the owner gets the account event");
  assert.equal(await storedEvent(demoA.orgId, "msg_demo_account_1"), null);
  assert.equal(await storedEvent(demoB.orgId, "msg_demo_account_1"), null);

  const named = await signedWebhook({
    type: "v2.payment.captured",
    data: { id: "pmt_demo_named", account_id: SHARED, status: "captured", amount: 1000, user_fields: { organization_id: demoB.orgId, payment_id: "payment_unknown" } }
  }, "msg_demo_named");
  assert.equal(named.statusCode, 200, named.body);
  assert.ok(await storedEvent(demoB.orgId, "msg_demo_named"), "routed by the organization id we put in user_fields");
  assert.equal(await storedEvent(owner.orgId, "msg_demo_named"), null);

  const { demoPayments } = await import("../development/demo-payments/index.js");
  const charged = await (await demoPayments(demoA.auth)).charge({ projectId: demoA.projectId, amountCents: 5_000, at: new Date(Date.now() - 40 * 86_400_000).toISOString() });
  const byReference = await signedWebhook({
    type: "v2.payment.updated",
    data: { id: "pmt_demo_ref", account_id: SHARED, status: "captured", amount: 5_000, reference_id: charged.paymentId }
  }, "msg_demo_reference");
  assert.equal(byReference.statusCode, 200, byReference.body);
  assert.ok(await storedEvent(demoA.orgId, "msg_demo_reference"), "routed by our payment id the event refers to");

  const nobody = await signedWebhook({ type: "v2.payment.captured", data: { id: "pmt_owner", account_id: SHARED, status: "captured", amount: 700 } }, "msg_demo_owner_payment");
  assert.equal(nobody.statusCode, 200, nobody.body);
  assert.ok(await storedEvent(owner.orgId, "msg_demo_owner_payment"), "a payment no sharer recognises is the owner's");
});

test("history: dated simulator charges are recorded like live ones, paid out on past dates, refunded and disputed through the simulator", async () => {
  const { demoPayments } = await import("../development/demo-payments/index.js");
  const pay = await demoPayments(demoB.auth);
  const day = 86_400_000;
  const now = Date.now();
  const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
  const charges = await pay.chargeMany([
    { id: "payment_demo_hist_1", projectId: demoB.projectId, amountCents: 620_000, at: at(400), payer: { name: "Pat Lee", zip: "62704" } },
    { id: "payment_demo_hist_2", projectId: demoB.projectId, amountCents: 465_000, at: at(380), rail: "bank", initiatedBy: "customer" },
    { id: "payment_demo_hist_3", projectId: demoB.projectId, amountCents: 125_000, at: at(1), initiatedBy: "merchant" }
  ]);
  assert.equal(charges.length, 3);
  assert.ok(charges[0]!.feeCents > 0, "the plan's card fee");
  assert.equal(charges[1]!.rail, "bank");
  // Ids look like Forward's (prefix + 27-character KSUID), never "_mock_".
  const FORWARD_ID = (prefix: string) => new RegExp(`^${prefix}_[0-9A-Za-z]{27}$`);
  assert.match(charges[0]!.providerPaymentId, FORWARD_ID("pmt"));
  assert.match(charges[0]!.providerIntentId, FORWARD_ID("pi"));
  const again = await pay.charge({ id: "payment_demo_hist_1", projectId: demoB.projectId, amountCents: 620_000, at: at(400) });
  assert.equal(again.providerPaymentId, charges[0]!.providerPaymentId, "the same payment id never charges twice");

  const { readPayment } = await import("../payments/storage.js");
  const first = await readPayment(demoB.orgId, "payment_demo_hist_1") as any;
  assert.equal(first.status, "settled");
  assert.equal(first.provider, "mock");
  assert.equal(first.processor.provider_payment_id, charges[0]!.providerPaymentId);
  assert.equal(first.received_at, at(400));
  assert.match(first.method.label, /ending in \d{4}$/);

  const settled = await pay.settleThrough();
  assert.equal(settled.payouts.length, 2, "one payout per day; yesterday's payment is not paid out yet");
  const { listPayouts } = await import("../payments/payouts.js");
  const payouts = await listPayouts(demoB.orgId);
  assert.equal(payouts.length, 2);
  for (const payout of payouts) {
    assert.ok(Date.parse(payout.created_at as string) < now - 300 * day, `payout dated in the past: ${payout.created_at}`);
    assert.equal(payout.status, "completed");
    assert.ok(payout.arrived_at);
    assert.match(String(payout.provider_payout_id || payout.id), /^(po_[0-9A-Za-z]{27}|payout_)/);
    assert.doesNotMatch(JSON.stringify(payout), /_mock_/);
  }
  const cleared = await readPayment(demoB.orgId, "payment_demo_hist_1") as any;
  assert.ok(cleared.cleared_at && Date.parse(cleared.cleared_at) < now - 300 * day, "cleared when its payout arrived");
  const recent = await readPayment(demoB.orgId, "payment_demo_hist_3") as any;
  assert.ok(!recent.cleared_at, "a payment from yesterday is still on its way");

  const refund = await pay.refund({ paymentId: "payment_demo_hist_1", amountCents: 20_000, at: at(390), reason: "Leftover materials credit" });
  assert.equal(refund.provider_action, "refunded");
  const refunded = await readPayment(demoB.orgId, "payment_demo_hist_1") as any;
  assert.equal(refunded.status, "partially_refunded");

  const dispute = await pay.dispute({ paymentId: "payment_demo_hist_2", at: at(360), outcome: "won" });
  assert.equal(dispute.dispute.status, "won");
  const { listDocuments } = await import("../platform/storage.js");
  const disputes = await listDocuments(demoB.orgId, "payment_disputes");
  assert.equal(disputes.length, 1);
  assert.match(dispute.dispute.id, FORWARD_ID("dp"));
  assert.doesNotMatch(JSON.stringify(refunded.processor || {}), /_mock_/);

  const cash = await pay.recordOffline({ projectId: demoB.projectId, amountCents: 45_000, method: "check", checkNumber: "1042", at: at(200) });
  const check = await readPayment(demoB.orgId, cash.paymentId) as any;
  assert.equal(check.method.type, "check");
  assert.equal(check.provider, undefined, "a check is recorded, not charged");
});

test("the simulator's history never runs on production data", async () => {
  const { env } = await import("../src/config/env.js");
  const original = env.dataEnvironment;
  (env as any).dataEnvironment = "production";
  try {
    const { demoPayments } = await import("../development/demo-payments/index.js");
    await assert.rejects(demoPayments(demoB.auth), /development data only/);
    const { chargeSimulatorHistory } = await import("../payments/providers/mock.js");
    await assert.rejects(chargeSimulatorHistory(demoB.orgId, [{ payment_id: "payment_x", amount_cents: 100, rail: "card", at: new Date().toISOString() }]), /never runs on production data/);
    const { connectSharedSandboxAccount } = await import("../payments/shared_sandbox.js");
    await assert.rejects(connectSharedSandboxAccount(demoB.orgId), /only for development data/);
  } finally {
    (env as any).dataEnvironment = original;
  }
});
