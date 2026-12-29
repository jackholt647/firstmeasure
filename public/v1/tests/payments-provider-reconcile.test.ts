import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

/**
 * Notices that never came (docs/architecture/payments.md): Forward's own lists compared with what we recorded, and the
 * difference written by the webhook handlers, once. Forward is a stand-in at the fetch seam with the live wire shapes
 * (payment intents, ledger lines, reversals and payouts read from the sandbox on 2026-12-29).
 */
const API = "https://api.sandbox.getfwd.test";
const HOUR = 3_600_000, DAY = 24 * HOUR;
const realFetch = globalThis.fetch;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const fake = { intents: [] as any[], refunds: [] as any[], reversals: [] as any[], payouts: [] as any[], lines: new Map<string, any[]>(), payments: new Map<string, any>(), account: {} as any, banks: [] as any[], down: false };
const calls: string[] = [];
const sentTo = new Map<string, number>();
let storageRoot = "", seq = 0;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function forward(url: string, init: RequestInit = {}) {
  const at = new URL(url), name = at.pathname, method = String(init.method || "GET");
  calls.push(`${method} ${name}${at.search}`);
  if (fake.down) return json(503, { message: "down" });
  const page = (rows: any[]) => {
    const after = at.searchParams.get("starting_after"), limit = Number(at.searchParams.get("limit") || 10), start = after ? rows.findIndex((row) => row.id === after) + 1 : 0;
    assert.equal(at.searchParams.has("size"), false, "these lists page with limit");
    return json(200, { data: rows.slice(start, start + limit), meta: { has_more: start + limit < rows.length, limit } });
  };
  if (name === "/payment_intents") return page(fake.intents);
  if (name === "/reversals") return page(fake.reversals);
  if (name === "/payouts") return page(fake.payouts);
  if (name === "/disputes") return page([]);
  if (name === "/transactions") return page(fake.lines.get(at.searchParams.get("payout_id")!) || []);
  if (name === "/transactions/search") {
    const body = JSON.parse(String(init.body)), rows = fake.refunds.filter((refund) => refund.updated_at >= body.updated_at_start);
    assert.ok(body.page >= 1);
    return json(200, { data: rows.slice((body.page - 1) * body.limit, body.page * body.limit).map((refund) => ({ id: `tx_${refund.id}`, source_type: "refund", source_id: refund.id, root_source_id: refund.id, amount: -refund.amount, updated_at: refund.updated_at })) });
  }
  const one = (rows: any[], id: string) => { const row = rows.find((entry) => entry.id === id); return row ? json(200, row) : json(404, { message: "not found" }); };
  const [, kind, id] = name.split("/");
  if (kind === "refunds") return one(fake.refunds, id!);
  if (kind === "payouts") return one(fake.payouts, id!);
  if (kind === "payments") return fake.payments.has(id!) ? json(200, fake.payments.get(id!)) : json(404, { message: "not found" });
  if (kind === "accounts" && id) return json(200, fake.account);
  if (kind === "bank_accounts") return json(200, { data: fake.banks });
  if (kind === "applications") return json(200, { id, status: "APPROVED" });
  return json(404, { message: `no ${method} ${name}` });
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-payments-reconcile-test-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"), EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
    FORWARD_API_BASE: API, FORWARD_PRIVATE_KEY: "test_key_fake_private", FORWARD_PUBLIC_KEY: "test_pkey_fake_public", FORWARD_REQUEST_TIMEOUT_MS: "2000" });
  globalThis.fetch = (async (input: any, init?: RequestInit) => String(input?.url || input).startsWith(API) ? forward(String(input?.url || input), init) : realFetch(input, init)) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function company(options: { accountId?: string; shared?: boolean } = {}) {
  const orgId = `org_reconcile_${++seq}`, accountId = options.accountId || `acct_fake_${seq}`;
  const { createOrganization, saveGlobal } = await import("../platform/storage.js");
  await createOrganization({ id: orgId, name: `Reconcile ${seq}` } as any);
  await enableExpandedPlatformFixture(orgId);
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, money: true }, money: { merchant_processing: true, take_payment: true } } } }, { replace: false });
  const { upsertMerchantConfig } = await import("../payments/merchant_config.js");
  await upsertMerchantConfig(orgId, { provider: "forward", forward: { business_id: `bus_${accountId}`, application_id: options.shared ? "" : `aapp_${accountId}`, account_id: accountId, boarding_status: "APPROVED", processing_enabled: true, payouts_enabled: true, shared_account: options.shared === true } }, { skipFlag: true });
  if (!options.shared) fake.account = { account_id: accountId, business_id: `bus_${accountId}`, processing_enabled: true, payouts_enabled: true, bank_account_id: "ba_1", bank_account_mask: "6789", bank_account_validation_status: "VALIDATED" };
  return { orgId, accountId };
}
function reset() { Object.assign(fake, { intents: [], refunds: [], reversals: [], payouts: [], down: false, lines: new Map(), payments: new Map() }); calls.length = 0; }
/** A charge at Forward; what we recorded of it is up to the test. */
function charge(orgId: string, id: string, over: any = {}) {
  const { user_fields, created = 3 * HOUR, ...rest } = over;
  const payment = { id: `pmt_${id}`, status: "captured", amount: 10_000, currency: "USD", payment_rail_type: "card", payment_intent_id: `pi_${id}`, created_at: ago(created), updated_at: ago(created), ...rest };
  fake.intents.push({ id: `pi_${id}`, status: payment.status, amount: payment.amount, currency: "USD", reference_id: `payment_${id}`, user_fields: user_fields ?? { organization_id: orgId, payment_id: `payment_${id}` }, created_at: payment.created_at, latest_payment: payment });
  fake.payments.set(payment.id, payment);
  return payment;
}
async function record(orgId: string, id: string, over: any = {}) {
  const { createPayment } = await import("../payments/storage.js"), { PROVIDER_WEBHOOK_CTX } = await import("../payments/payouts.js");
  const { rail = "card", ...rest } = over;
  return createPayment(orgId, { id: `payment_${id}`, amount_cents: 10_000, status: "settled", provider: "forward", method: { type: rail === "bank" ? "ach" : "card" }, processor: { provider: "forward", provider_payment_id: `pmt_${id}`, rail }, ...rest }, PROVIDER_WEBHOOK_CTX);
}
const payments = async (orgId: string) => {
  const { listDocuments } = await import("../platform/storage.js");
  return new Map((await listDocuments(orgId, "payment_transactions")).map((doc: any) => [doc.id, doc.data]));
};
/** One comparison and everything it queued. */
async function compare(accountId: string, orgIds: string[], now = Date.now()) {
  const { reconcileMerchantAccount } = await import("../payments/provider_reconcile.js"), { getMerchantConfigForOps } = await import("../payments/merchant_config.js");
  const result = await reconcileMerchantAccount(accountId, await Promise.all(orgIds.map(async (orgId) => ({ orgId, config: (await getMerchantConfigForOps(orgId))! }))), { now });
  // Queued events start on their own; wait until each is handled.
  const { drainForwardWebhookInbox } = await import("../payments/webhooks_forward.js"), { listDocuments } = await import("../platform/storage.js");
  for (let turn = 0; turn < 100; turn += 1) {
    await drainForwardWebhookInbox();
    const events = (await Promise.all(orgIds.map((orgId) => listDocuments(orgId, "payment_provider_events")))).flat().map((doc: any) => doc.data).filter((event) => String(event.svix_id).startsWith("reconcile:"));
    if (events.length >= (sentTo.get(accountId) ?? 0) + result.sent && events.every((event) => event.processed)) { sentTo.set(accountId, events.length); return result; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("the queued events were not handled");
}

test("a payment whose notice was lost is settled, failed, voided or listed as unmatched, and a second comparison finds nothing", async () => {
  reset();
  const { orgId, accountId } = await company();
  for (const id of ["agree", "bounced", "voided"]) await record(orgId, id);
  await record(orgId, "cleared", { status: "pending", rail: "bank" });
  await record(orgId, "retried");
  charge(orgId, "agree");
  charge(orgId, "cleared", { payment_rail_type: "us_bank_ach" });
  charge(orgId, "bounced", { status: "failed", failure_message: "Account closed" });
  charge(orgId, "voided", { status: "voided" });
  charge(orgId, "portal", { user_fields: {} });
  charge(orgId, "declined", { status: "failed" });
  charge(orgId, "young", { created: 60_000 });
  // An earlier declined attempt of a payment that later went through.
  fake.intents.push({ ...fake.intents[0], id: "pi_retry", reference_id: "payment_retried", user_fields: { organization_id: orgId, payment_id: "payment_retried" }, latest_payment: { ...fake.intents[0].latest_payment, id: "pmt_first_try", status: "failed" } });

  const first = await compare(accountId, [orgId]);
  assert.deepEqual([first.error, first.sent], ["", 4]);
  const now = await payments(orgId);
  assert.equal(now.get("payment_agree").status, "settled");
  assert.equal(now.get("payment_cleared").status, "settled");
  assert.equal(now.get("payment_bounced").status, "returned", "it had been recorded as paid");
  assert.equal(now.get("payment_voided").status, "voided");
  assert.equal(now.get("payment_retried").status, "settled");
  assert.equal(now.get("payment_provider_pmt_portal").metadata.provider_unmatched, true, "taken in Forward's portal: waits to be matched");
  assert.equal([...now.values()].length, 6, "no record for a declined or a brand new charge");

  const again = await compare(accountId, [orgId]);
  assert.deepEqual([again.error, again.sent], ["", 0]);
  assert.deepEqual(await payments(orgId), now);
});

test("a bank payment we wait for is asked about even when it is older than the list", async () => {
  reset();
  const { orgId, accountId } = await company();
  await record(orgId, "old", { status: "pending", rail: "bank" });
  const { patchPaymentProviderFields } = await import("../payments/storage.js");
  await patchPaymentProviderFields(orgId, "payment_old", { created_at: ago(60 * DAY) });
  fake.payments.set("pmt_old", { id: "pmt_old", status: "captured", amount: 10_000, payment_rail_type: "us_bank_ach", updated_at: ago(DAY) });
  assert.equal((await compare(accountId, [orgId])).sent, 1);
  assert.equal((await payments(orgId)).get("payment_old").status, "settled");
});

test("refunds and bank returns made at Forward are recorded once, and our own refunds are known", async () => {
  reset();
  const { orgId, accountId } = await company();
  for (const id of ["refunded", "ours"]) { await record(orgId, id); charge(orgId, id); }
  await record(orgId, "returned", { rail: "bank" }); charge(orgId, "returned", { payment_rail_type: "us_bank_ach", created: 80 * DAY });
  const { refundPayment } = await import("../payments/storage.js"), { PROVIDER_WEBHOOK_CTX } = await import("../payments/payouts.js");
  await refundPayment(orgId, "payment_ours", { amount_cents: 1_000, processor: { provider: "forward", provider_refund_id: "ref_ours", provider_payment_id: "pmt_ours" } }, PROVIDER_WEBHOOK_CTX);
  const refund = (id: string, payment: string, amount: number, status = "succeeded") => ({ id, status, amount, currency: "USD", payment_id: payment, created_at: ago(2 * HOUR), updated_at: ago(2 * HOUR) });
  fake.refunds = [refund("ref_portal", "pmt_refunded", 2_500), refund("ref_ours", "pmt_ours", 1_000), refund("ref_failed", "pmt_refunded", 100, "failed")];
  fake.reversals = [{ id: "rev_1", payment_id: "pmt_returned", amount: 10_000, reversal_reason: "Insufficient funds", reversal_code: "R01", created_at: ago(5 * HOUR) }];

  assert.deepEqual((({ sent, error }) => ({ sent, error }))(await compare(accountId, [orgId])), { sent: 2, error: "" });
  const now = [...(await payments(orgId)).values()], refunds = now.filter((payment) => payment.kind === "customer_refund");
  assert.deepEqual(refunds.map((payment) => [payment.processor.provider_refund_id, payment.amount_cents]).sort(), [["ref_ours", 1_000], ["ref_portal", 2_500]]);
  assert.equal(now.find((payment) => payment.id === "payment_returned").status, "returned");

  // The webhook arrives after all, and so does another comparison: nothing is written twice.
  const { ingestForwardEvent } = await import("../payments/webhooks_forward.js");
  await ingestForwardEvent(orgId, "msg_late", "v2.refund.created", { type: "v2.refund.created", data: fake.refunds[0] });
  assert.equal((await compare(accountId, [orgId])).sent, 0);
  assert.equal([...(await payments(orgId)).values()].length, now.length);
});

test("a payout is recorded with its payments and fees, which Forward names only in its ledger, and undone when the bank sends it back", async () => {
  reset();
  const { orgId, accountId } = await company();
  for (const id of ["p1", "p2"]) { await record(orgId, id); charge(orgId, id); }
  const payout = { id: "po_1", status: "staged", amount: 19_400, net_amount: 19_400, fee_amount: 0, currency: "USD", transaction_count: 4, transaction_summary: [{ type: "payment", count: 2, amount: 20_000 }, { type: "fee", count: 2, amount: -600 }], created_at: ago(DAY), updated_at: ago(5 * HOUR) } as any;
  fake.payouts = [payout];
  fake.lines.set("po_1", ["p1", "p2"].flatMap((id) => [{ id: `tx_${id}`, source_type: "payment", source_id: `pmt_${id}`, root_source_id: `pmt_${id}`, amount: 10_000 }, { id: `tx_f_${id}`, source_type: "fee", source_id: `fee_${id}`, root_source_id: `pmt_${id}`, amount: -300 }]));
  const { listPayouts, payoutIsOpen } = await import("../payments/payouts.js");

  assert.equal((await compare(accountId, [orgId])).sent, 1);
  let [stored] = await listPayouts(orgId) as any[];
  assert.deepEqual([stored.status, stored.amount_cents, stored.fee_cents, stored.transaction_ids.sort()], ["staged", 19_400, 600, ["payment_p1", "payment_p2"]]);
  assert.equal(payoutIsOpen(stored), true, "staged: on its way, not arrived");
  assert.deepEqual((({ fee_cents, merchant_amount_cents, payout_id }) => ({ fee_cents, merchant_amount_cents, payout_id }))((await payments(orgId)).get("payment_p1")), { fee_cents: 300, merchant_amount_cents: 9_700, payout_id: stored.id });
  assert.equal((await compare(accountId, [orgId])).sent, 0);

  Object.assign(payout, { status: "completed", completed_at: ago(2 * HOUR), updated_at: ago(2 * HOUR) });
  assert.equal((await compare(accountId, [orgId])).sent, 1);
  [stored] = await listPayouts(orgId) as any[];
  assert.deepEqual([stored.status, stored.arrived_at], ["completed", payout.completed_at]);
  assert.equal((await payments(orgId)).get("payment_p1").reconciliation.state, "cleared");

  // An older notice delivered late does not take it back.
  const { ingestForwardEvent } = await import("../payments/webhooks_forward.js");
  await ingestForwardEvent(orgId, "msg_stale", "v2.payout.staged", { type: "v2.payout.staged", data: { ...payout, status: "staged", updated_at: ago(5 * HOUR) } });
  assert.equal(((await listPayouts(orgId)) as any[])[0].status, "completed");

  Object.assign(payout, { status: "returned", updated_at: ago(HOUR) });
  assert.equal((await compare(accountId, [orgId])).sent, 1);
  assert.equal((await payments(orgId)).get("payment_p1").reconciliation.state, "open", "the money did not arrive after all");
});

test("organizations sharing one account each get only their own payments, and only the owner its payouts", async () => {
  reset();
  const owner = await company(), sharer = await company({ accountId: owner.accountId, shared: true });
  await record(sharer.orgId, "s1", { status: "pending", rail: "bank" });
  charge(sharer.orgId, "s1", { payment_rail_type: "us_bank_ach" });
  charge(owner.orgId, "gone", { user_fields: { organization_id: "org_deleted", payment_id: "payment_gone" } });
  fake.payouts = [{ id: "po_all", status: "pending", amount: 9_000, transaction_count: 0, created_at: ago(DAY), updated_at: ago(DAY) }];
  assert.equal((await compare(owner.accountId, [owner.orgId, sharer.orgId])).sent, 2);
  assert.equal((await payments(sharer.orgId)).get("payment_s1").status, "settled");
  assert.equal((await payments(owner.orgId)).size, 0);
  const { listPayouts } = await import("../payments/payouts.js");
  assert.deepEqual([(await listPayouts(owner.orgId)).length, (await listPayouts(sharer.orgId)).length], [1, 0]);
});

test("each account is compared every six hours, and a failed run looks back again next time", async () => {
  reset();
  const { orgId, accountId } = await company();
  const { runProviderReconcileTick } = await import("../payments/provider_reconcile.js"), { readDocument } = await import("../platform/storage.js");
  const state = async () => (await readDocument(orgId, "payment_provider_sync", "forward") as any).data;
  const start = Date.now() + DAY;
  fake.down = true;
  assert.ok((await runProviderReconcileTick({ now: start })).some((failed) => failed.account_id === accountId && failed.error));
  assert.equal((await state()).last_ok_at, "");
  fake.down = false;
  const mine = () => calls.filter((call) => call.startsWith("GET /payment_intents")).length;
  calls.length = 0;
  await runProviderReconcileTick({ now: start + 5 * HOUR });
  assert.equal(mine(), 0, "not due yet");
  assert.deepEqual(await runProviderReconcileTick({ now: start + 6 * HOUR }), []);
  assert.ok(mine() > 0);
  assert.equal((await state()).last_ok_at, new Date(start + 6 * HOUR).toISOString());
  assert.equal((await state()).error, "");
});
