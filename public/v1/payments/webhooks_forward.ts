import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";

import { env } from "../src/config/env.js";
import { deleteDocument, listDocuments, readDocument, readDocuments, upsertDocument, type JsonObject } from "../platform/storage.js";
import {
  drainWebhookInbox,
  kickWebhookInbox,
  startWebhookInboxRetryTimer,
  storeWebhookInboxEvent,
  type WebhookInboxConfig,
  type WebhookInboxRow
} from "../platform/webhook_inbox.js";
import { requeueWebhookInboxEvent } from "../messaging/communications_storage.js";
import { findOrganizationByForwardIds, getMerchantConfigForOps, maybeNotifyMerchantApproved, upsertMerchantConfig } from "./merchant_config.js";
import { processingIsOn } from "./boarding_sync.js";
import { syncPayoutBank } from "./payout_bank.js";
import { findCheckoutByPaymentId, finishCheckoutFromProvider, PAYMENT_CHECKOUT_COLLECTION } from "./intake.js";
import { refundInFlight } from "./provider_refunds.js";
import { createForwardAdapter, createForwardBoardingAdapter, forwardConfigured } from "./providers/forward.js";
import {
  PROVIDER_WEBHOOK_CTX,
  readPayoutMembers,
  upsertPayoutFromEvent
} from "./payouts.js";
import { upsertDisputeFromEvent } from "./disputes.js";
import {
  failRecordedPayment,
  PAYMENT_INTENT_COLLECTION,
  PAYMENT_TRANSACTION_COLLECTION,
  patchPaymentProviderFields,
  settlePendingPayment,
  refundPayment
} from "./storage.js";

/**
 * Forward webhook receiver — POST /v1/payments/webhooks/forward.
 *
 * Unauthenticated but signature-verified: Forward signs webhooks Svix-style
 * (svix-id / svix-timestamp / svix-signature headers, HMAC-SHA256 over
 * `{id}.{timestamp}.{body}` with a base64 `whsec_` secret). Verified events
 * are stored per-org in the `payment_provider_events` collection keyed by the
 * Svix message id for idempotency and queued in the webhook inbox
 * (platform/webhook_inbox.ts); the request answers 200 once both are stored.
 * The event is then dispatched by `v2.*` type prefix from its stored record:
 * by the platform worker in a cluster (task webhook-inbox-forward), by this
 * process otherwise, and again with a backoff while it fails.
 * Completely separate from the Stripe SaaS-billing webhook path.
 */

export const PAYMENT_PROVIDER_EVENT_COLLECTION = "payment_provider_events";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function headerValue(headers: JsonObject, name: string) {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? cleanText(value[0]) : cleanText(value);
}

function decodeWebhookSecret(secret: string) {
  const encoded = cleanText(secret).replace(/^whsec_/, "");
  return Buffer.from(encoded, "base64");
}

export function verifyForwardWebhookSignature(input: {
  id: string;
  timestamp: string;
  body: Buffer | string;
  signatureHeader: string;
  secret?: string;
  nowMs?: number;
  toleranceSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  const secret = cleanText(input.secret ?? env.forwardWebhookSecret);
  if (!secret) return { ok: false, reason: "webhook_secret_missing" };
  const id = cleanText(input.id);
  const timestamp = cleanText(input.timestamp);
  const signatureHeader = cleanText(input.signatureHeader);
  if (!id || !timestamp || !signatureHeader) return { ok: false, reason: "webhook_signature_missing" };
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: "webhook_timestamp_invalid" };
  const toleranceMs = (input.toleranceSeconds ?? env.forwardWebhookToleranceSeconds) * 1000;
  const nowMs = input.nowMs ?? Date.now();
  if (Math.abs(nowMs - Number(timestamp) * 1000) > toleranceMs) {
    return { ok: false, reason: "webhook_timestamp_invalid" };
  }
  let key: Buffer;
  try {
    key = decodeWebhookSecret(secret);
  } catch {
    return { ok: false, reason: "webhook_secret_invalid" };
  }
  if (!key.length) return { ok: false, reason: "webhook_secret_invalid" };
  const body = Buffer.isBuffer(input.body) ? input.body : Buffer.from(String(input.body), "utf8");
  const expected = createHmac("sha256", key)
    .update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`, "utf8"), body]))
    .digest();
  // The signature header carries space-delimited `v1,<base64>` entries so
  // secrets can rotate; any matching signature verifies the message.
  const candidates = signatureHeader.split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3));
  for (const candidate of candidates) {
    let actual: Buffer;
    try {
      actual = Buffer.from(candidate, "base64");
    } catch {
      continue;
    }
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return { ok: true };
  }
  return { ok: false, reason: "webhook_signature_invalid" };
}

function eventDocumentId(svixId: string) {
  // Platform document ids are lowercased [a-z0-9_-]; keep the mapping
  // deterministic so redelivered messages hit the same id.
  return cleanText(svixId).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

/**
 * Forward's live deliveries are CloudEvents: `type` without the `v2.` prefix
 * (`payment.failed`) and the record under `data.object`. Handlers read the
 * `v2.` event names and the record's fields on `data`, so the envelope is
 * normalized once here; `data.object` stays for anything that looks there.
 */
export function normalizeForwardEvent(raw: JsonObject): JsonObject {
  const data = asObject(raw.data);
  const object = asObject(data.object);
  const flattened = Object.keys(object).length && !cleanText(data.id) ? { ...object, ...data, object } : data;
  const type = cleanText(raw.type || raw.event_type);
  return { ...raw, type: type && !type.startsWith("v2.") ? `v2.${type}` : type, data: flattened };
}

function forwardEventIds(event: JsonObject) {
  const data = asObject(event.data);
  const nested = asObject(data.object);
  // LIVE-VERIFIED id prefixes (sandbox 2026-08-13): businesses are `bus_`,
  // applications are `aapp_` (mock keeps the older `app_`/`biz_` spellings).
  const id = cleanText(data.id);
  const isAccount = id.startsWith("acct_") || id.startsWith("acc_");
  const isApplication = id.startsWith("aapp_") || id.startsWith("app_");
  const isBusiness = id.startsWith("bus_") || id.startsWith("biz_");
  return {
    account_id: cleanText(data.account_id || nested.account_id || (isAccount ? id : "")),
    application_id: cleanText(data.application_id || nested.application_id || data.onboarding_application_id || (isApplication ? id : "")),
    business_id: cleanText(data.business_id || nested.business_id || (isBusiness ? id : "")),
    external_account_id: cleanText(data.external_account_id || nested.external_account_id)
  };
}

export async function storeForwardEvent(orgId: string, svixId: string, eventType: string, event: JsonObject, options: { provider?: string } = {}): Promise<{ stored: boolean; retry?: boolean }> {
  const documentId = eventDocumentId(svixId);
  const provider = cleanText(options.provider) || "forward";
  const existing = await readDocument(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION, documentId).catch(() => null);
  // An event whose processing failed is processed again when it comes back.
  if (existing) return { stored: false, retry: asObject(asObject(existing).data).processed === false };
  await upsertDocument(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION, {
    id: documentId,
    data: {
      id: documentId,
      provider,
      svix_id: cleanText(svixId),
      event_type: eventType,
      event,
      processed: false,
      received_at: new Date().toISOString()
    },
    metadata: { kind: "payment_provider_event", provider, event_type: eventType }
  }, { replace: false });
  return { stored: true };
}

async function markForwardEvent(orgId: string, svixId: string, patch: JsonObject) {
  const documentId = eventDocumentId(svixId);
  const existing = asObject(asObject(await readDocument(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION, documentId).catch(() => null)).data);
  if (!cleanText(existing.id)) return;
  await upsertDocument(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION, {
    id: documentId,
    data: { ...existing, ...patch },
    metadata: { kind: "payment_provider_event", provider: cleanText(existing.provider), event_type: cleanText(existing.event_type) }
  }, { replace: true });
}

async function handleApplicationEvent(orgId: string, eventType: string, event: JsonObject) {
  const data = asObject(event.data);
  const occurredAt = cleanText(event.timestamp || data.updated_at || event.created_at);
  const previous = cleanText((await getMerchantConfigForOps(orgId).catch(() => null))?.forward.application_event_at);
  if (occurredAt && previous && Date.parse(occurredAt) < Date.parse(previous)) return;
  // Sandbox approvals arrive as MANUALLY_APPROVED — store the normalized
  // APPROVED the rest of the platform keys on.
  const rawStatus = cleanText(data.status).toUpperCase();
  const status = rawStatus === "MANUALLY_APPROVED" ? "APPROVED" : rawStatus;
  await upsertMerchantConfig(orgId, {
    forward: {
      ...(status ? { boarding_status: status } : {}),
      ...(cleanText(data.id).startsWith("aapp_") || cleanText(data.id).startsWith("app_") ? { application_id: cleanText(data.id) } : {}),
      ...(cleanText(data.processing_plan_id) ? { processing_plan_id: cleanText(data.processing_plan_id) } : {}),
      ...(occurredAt && Number.isFinite(Date.parse(occurredAt)) ? { application_event_at: new Date(occurredAt).toISOString() } : {}),
      last_event_at: new Date().toISOString()
    }
  }, { skipFlag: true });
  if (status === "APPROVED" || status === "MANUALLY_APPROVED") {
    await maybeNotifyMerchantApproved(orgId).catch(() => null);
  }
}

async function handleAccountEvent(orgId: string, eventType: string, event: JsonObject) {
  const data = asObject(event.data);
  const accountId = cleanText(data.id).startsWith("acct_") || cleanText(data.id).startsWith("acc_") ? cleanText(data.id) : cleanText(data.account_id);
  const now = new Date().toISOString();
  // processing/payouts enable/disable events are the state change itself.
  const flag = (name: string, on: string, off: string) => eventType === on ? true : eventType === off ? false
    : data[name] !== undefined ? data[name] === true : undefined;
  const processing = flag("processing_enabled", "v2.account.processing_enabled", "v2.account.processing_disabled");
  const payouts = flag("payouts_enabled", "v2.account.payouts_enabled", "v2.account.payouts_disabled");
  const real = !!accountId && cleanText(event.provider || data.provider) !== "mock" && forwardConfigured();
  // "On" is taken from Forward's word only once a payment can be opened (processingIsOn), below.
  const known = (await getMerchantConfigForOps(orgId))?.forward.processing_enabled === true, asked = real && !known;
  const patch: JsonObject = {
    ...(accountId ? { account_id: accountId } : {}),
    ...(processing === false || (processing && !asked) ? { processing_enabled: processing } : {}),
    ...(payouts !== undefined ? { payouts_enabled: payouts } : {}),
    ...(cleanText(data.status) ? { account_status: cleanText(data.status).toUpperCase() } : {}),
    ...(cleanText(data.mid) ? { gateway_mid: cleanText(data.mid) } : {}),
    // Mandatory for Forward certification: the account is boarded to the
    // gateway and ready to process.
    ...(eventType === "v2.account.gateway_updated" ? { gateway_updated_at: now } : {}),
    ...(eventType === "v2.account.closed" ? { processing_enabled: false, payouts_enabled: false, account_status: "CLOSED" } : {}),
    last_event_at: now
  };
  await upsertMerchantConfig(orgId, { forward: patch }, { skipFlag: true });
  // Webhook bodies can be partial; the account itself is authoritative.
  if (real) {
    const account = await createForwardBoardingAdapter({ accountId }).getAccount(accountId).catch(() => null);
    if (account) {
      await upsertMerchantConfig(orgId, {
        forward: {
          processing_enabled: await processingIsOn(account, known && processing !== false),
          payouts_enabled: account.payouts_enabled,
          ...(account.status ? { account_status: account.status } : {}),
          ...(account.gateway_mid ? { gateway_mid: account.gateway_mid } : {})
        }
      }, { skipFlag: true });
    }
  }
  if (accountId) {
    await syncPayoutBank(orgId).catch(() => false);
    await maybeNotifyMerchantApproved(orgId).catch(() => null);
  }
}

function documentData(doc: unknown) {
  return asObject(asObject(doc).data);
}

function documentView(doc: unknown): JsonObject {
  const source = asObject(doc);
  return {
    ...documentData(doc),
    id: cleanText(documentData(doc).id || source.id),
    created_at: cleanText(source.created_at || documentData(doc).created_at),
    updated_at: cleanText(source.updated_at || documentData(doc).updated_at)
  };
}

function cents(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

/** Our-side identifiers a provider event may carry back to us. */
function ourReferenceIds(data: JsonObject) {
  const userFields = asObject(data.user_fields);
  return [cleanText(userFields.payment_id), cleanText(userFields.payment_intent_id), cleanText(data.reference_id)].filter(Boolean);
}

async function findTransactionForPaymentEvent(orgId: string, data: JsonObject) {
  const references = ourReferenceIds(data);
  for (const reference of references) {
    const doc = await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, reference).catch(() => null);
    if (doc) return documentView(doc);
  }
  const providerPaymentId = cleanText(data.id);
  if (!providerPaymentId) return null;
  const match = (await listDocuments(orgId, PAYMENT_TRANSACTION_COLLECTION)).map(documentView)
    .find((payment) => cleanText(asObject(payment.processor).provider_payment_id) === providerPaymentId);
  return match ?? null;
}

/**
 * Whether a payment-side event refers to this organization's own records (our
 * payment, intent or checkout ids it echoes back). Reads by id only.
 */
async function eventRefersToOrganization(orgId: string, data: JsonObject) {
  for (const reference of ourReferenceIds(data)) {
    if (await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, reference).catch(() => null)) return true;
    if (await readDocument(orgId, PAYMENT_INTENT_COLLECTION, reference).catch(() => null)) return true;
    // A checkout's id follows its payment's (checkout_<x> for payment_<x>).
    if (reference.startsWith("payment_")
      && await readDocument(orgId, PAYMENT_CHECKOUT_COLLECTION, `checkout_${reference.slice("payment_".length)}`).catch(() => null)) return true;
  }
  return false;
}

async function handlePaymentIntentEvent(orgId: string, eventType: string, data: JsonObject) {
  const references = ourReferenceIds(data);
  for (const reference of references) {
    const doc = await readDocument(orgId, PAYMENT_INTENT_COLLECTION, reference).catch(() => null);
    if (!doc) continue;
    const intent = documentView(doc);
    const providerStatus = cleanText(data.status).toLowerCase() || cleanText(eventType.split(".").pop());
    const status = providerStatus === "captured" ? "captured"
      : providerStatus === "cancelled" ? "cancelled"
        : cleanText(intent.status) || "pending";
    await upsertDocument(orgId, PAYMENT_INTENT_COLLECTION, {
      id: cleanText(intent.id),
      data: {
        ...intent,
        status,
        provider: cleanText(data.provider) || cleanText(intent.provider) || "forward",
        provider_status: providerStatus,
        processor: { ...asObject(intent.processor), provider_intent_id: cleanText(data.id) },
        updated_at: new Date().toISOString()
      },
      metadata: { kind: "payment_intent", project_id: cleanText(intent.project_id), direction: cleanText(intent.direction), status }
    }, { replace: true });
    return;
  }
}

async function handleRefundCreatedEvent(orgId: string, event: JsonObject, eventType = "v2.refund.created") {
  const data = asObject(event.data);
  const providerRefundId = cleanText(data.id);
  if (!providerRefundId) return;
  // Dedupe: refunds initiated through our API already wrote the outbound
  // customer_refund transaction carrying the provider refund id.
  const existing = (await listDocuments(orgId, PAYMENT_TRANSACTION_COLLECTION)).map(documentView)
    .find((payment) => cleanText(payment.kind) === "customer_refund"
      && cleanText(asObject(payment.processor).provider_refund_id) === providerRefundId);
  if (existing) return;
  // A refund event's own id is the refund id; the payment linkage rides on
  // payment_id (plus any of our reference ids echoed through user_fields).
  const original = await findTransactionForPaymentEvent(orgId, { ...data, id: cleanText(data.payment_id || data.payment) });
  if (!original || cleanText(original.direction) !== "inbound") return;
  if (refundInFlight(original)) return;
  // A reversal of a whole bank payment is an ACH return: the debit failed
  // after the fact. It is recorded as a returned payment (allocations and
  // ledger reversed, `payment.failed` raised), not as a refund we issued.
  const bankPayment = cleanText(asObject(original.processor).rail) === "bank" || ["ach", "saved_ach", "bank"].includes(cleanText(asObject(original.method).type));
  const reversedCents = Math.max(0, cents(data.amount ?? data.amount_cents));
  if (eventType === "v2.reversal.created" && bankPayment && (!reversedCents || reversedCents >= cents(original.amount_cents))) {
    await failRecordedPayment(orgId, cleanText(original.id), {
      status: "returned",
      reason: cleanText(data.reason || data.return_reason || data.return_code) || "Returned by the bank.",
      processor: { provider_reversal_id: providerRefundId }
    });
    return;
  }
  // Provider-originated refund (e.g. issued from the processor dashboard):
  // mirror it through the existing refund flow so allocations reverse and the
  // original transaction's refunded state stays truthful.
  await refundPayment(orgId, cleanText(original.id), {
    amount_cents: Math.max(0, cents(data.amount ?? data.amount_cents)) || undefined,
    reason: cleanText(data.reason) || "provider_refund",
    provider: cleanText(data.provider) || "forward",
    processor: {
      provider: cleanText(data.provider) || "forward",
      provider_refund_id: providerRefundId,
      provider_payment_id: cleanText(data.payment_id || data.payment)
    },
    metadata: { provider_originated: true }
  }, PROVIDER_WEBHOOK_CTX).catch(() => null);
}

const NOTHING_TAKEN = new Set(["processing", "failed", "rejected", "declined", "voided", "canceled", "cancelled"]);

async function handlePaymentEvent(orgId: string, eventType: string, event: JsonObject) {
  const data = asObject(event.data);
  if (eventType.startsWith("v2.payment_intent.")) return handlePaymentIntentEvent(orgId, eventType, data);
  if (eventType === "v2.refund.created" || eventType === "v2.reversal.created") return handleRefundCreatedEvent(orgId, event, eventType);
  if (!eventType.startsWith("v2.payment.")) return;

  const providerStatus = cleanText(data.status).toLowerCase() || cleanText(eventType.split(".").pop());
  let matched = await findTransactionForPaymentEvent(orgId, data);
  if (!matched && ["captured", "created"].includes(cleanText(eventType.split(".").pop()))) {
    // A charge whose answer never reached us: finish it from the checkout.
    const checkout = await findCheckoutByPaymentId(orgId, cleanText(asObject(data.user_fields).payment_id || data.reference_id));
    if (checkout && ["unknown", "succeeded"].includes(cleanText(checkout.status)) && !cleanText(checkout.recorded_payment_id)) {
      await finishCheckoutFromProvider(orgId, cleanText(checkout.id)).catch(() => null);
      matched = await findTransactionForPaymentEvent(orgId, data);
    }
  }
  // An unmatched-settlement placeholder is never settled or failed itself;
  // it only waits for someone to match it to a real payment.
  const placeholder = matched && (cleanText(matched.kind) === "provider_payment" || asObject(matched.metadata).provider_unmatched === true);
  if (matched && !placeholder) {
    const matchedId = cleanText(matched.id);
    const lastPart = cleanText(eventType.split(".").pop());
    // A declined first attempt shares our payment id with the charge that
    // later succeeded; only the charge we recorded may change our record.
    const recordedCharge = cleanText(asObject(matched.processor).provider_payment_id);
    const sameCharge = !recordedCharge || recordedCharge === cleanText(data.id);
    if (!sameCharge) return;
    if (lastPart === "captured" && cleanText(matched.status) === "pending") {
      await settlePendingPayment(orgId, matchedId, { provider_status: providerStatus });
    } else if (["failed", "rejected"].includes(providerStatus) || lastPart === "failed") {
      if (!["failed", "returned"].includes(cleanText(matched.status))) {
        await failRecordedPayment(orgId, matchedId, {
          status: cleanText(matched.status) === "settled" ? "returned" : "failed",
          reason: cleanText(data.failure_message || data.return_message || data.decline_category_text || data.decline_category) || "The processor reported the payment failed.",
          processor: { provider_payment_id: cleanText(data.id) }
        });
      }
    } else if ((providerStatus === "voided" || lastPart === "cancelled") && !refundInFlight(matched)
      && ["settled", "pending"].includes(cleanText(matched.status))) {
      // Voided at the processor (e.g. in Forward's merchant portal).
      await failRecordedPayment(orgId, matchedId, { status: "voided", reason: "Voided at the processor.", processor: { provider_payment_id: cleanText(data.id) } });
    }
    await patchPaymentProviderFields(orgId, matchedId, {
      provider: cleanText(data.provider) || cleanText(matched.provider) || "forward",
      provider_status: providerStatus,
      ...(Number.isFinite(Number(data.fee ?? data.fee_cents)) ? { fee_cents: cents(data.fee ?? data.fee_cents) } : {}),
      ...(Number.isFinite(Number(data.merchant_amount ?? data.merchant_amount_cents))
        ? { merchant_amount_cents: cents(data.merchant_amount ?? data.merchant_amount_cents) }
        : {}),
      processor: {
        provider: cleanText(data.provider) || "forward",
        provider_payment_id: cleanText(data.id),
        ...(cleanText(data.payment_intent_id || data.payment_intent) ? { provider_intent_id: cleanText(data.payment_intent_id || data.payment_intent) } : {}),
        ...(cleanText(data.decline_category || data.decline_reason) ? { decline_category: cleanText(data.decline_category || data.decline_reason) } : {})
      }
    });
    return;
  }
  // Nothing was taken: the bank said no, or has not answered yet (its answer is an event of its own, and the two can
  // arrive in either order). Only money the processor took waits to be matched.
  const shadowId = `payment_provider_${cleanText(data.id).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 120)}`;
  if (NOTHING_TAKEN.has(providerStatus)) {
    if (providerStatus !== "processing" && placeholder && matched && cleanText(matched.id) === shadowId && !cleanText(matched.project_id)) await deleteDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, shadowId);
    return;
  }
  // Unmatched provider payment: keep a shadow record for later reconciliation
  // (pending status keeps it out of collected/reconciliation totals; direct
  // upsert avoids allocation/ledger side effects of createPayment).
  if (!["created", "captured"].includes(cleanText(eventType.split(".").pop()))) return;
  const providerPaymentId = cleanText(data.id);
  if (!providerPaymentId) return;
  const existingShadow = documentView(await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, shadowId).catch(() => null));
  const now = new Date().toISOString();
  await upsertDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, {
    id: shadowId,
    data: {
      ...existingShadow,
      id: shadowId,
      organization_id: orgId,
      direction: "inbound",
      kind: "provider_payment",
      status: "pending",
      provider_status: providerStatus,
      amount_cents: cents(data.amount ?? data.amount_cents) || cents(existingShadow.amount_cents),
      currency: cleanText(data.currency || existingShadow.currency || "USD").toUpperCase(),
      provider: cleanText(data.provider) || "forward",
      ...(Number.isFinite(Number(data.fee ?? data.fee_cents)) ? { fee_cents: cents(data.fee ?? data.fee_cents) } : {}),
      ...(Number.isFinite(Number(data.merchant_amount ?? data.merchant_amount_cents))
        ? { merchant_amount_cents: cents(data.merchant_amount ?? data.merchant_amount_cents) }
        : {}),
      processor: {
        ...asObject(existingShadow.processor),
        provider: cleanText(data.provider) || "forward",
        provider_payment_id: providerPaymentId,
        ...(cleanText(data.payment_intent_id || data.payment_intent) ? { provider_intent_id: cleanText(data.payment_intent_id || data.payment_intent) } : {})
      },
      metadata: { ...asObject(existingShadow.metadata), provider_unmatched: true },
      created_at: cleanText(existingShadow.created_at) || now,
      updated_at: now
    },
    metadata: { kind: "payment_transaction", project_id: "", direction: "inbound", payment_kind: "provider_payment", status: "pending" }
  }, { replace: true });
}

async function handlePayoutEvent(orgId: string, eventType: string, event: JsonObject) {
  const data = asObject(event.data);
  if (data.payment_ids !== undefined || cleanText(event.provider || data.provider) === "mock" || !forwardConfigured()) {
    await upsertPayoutFromEvent(orgId, eventType, event);
    return;
  }
  // Forward names no payments in a payout: its ledger lines do. Unread, the payout is recorded without them and the
  // comparison task (provider_reconcile.ts) reads them later.
  const accountId = cleanText((await getMerchantConfigForOps(orgId))?.forward.account_id);
  const members = accountId ? await readPayoutMembers(createForwardAdapter({ accountId }), cleanText(data.id)).catch(() => null) : null;
  await upsertPayoutFromEvent(orgId, eventType, members ? { ...event, data: { ...data, ...members } } : event);
}

async function handleDisputeEvent(orgId: string, eventType: string, event: JsonObject) {
  await upsertDisputeFromEvent(orgId, eventType, event);
}

export async function dispatchForwardEvent(orgId: string, eventType: string, event: JsonObject) {
  if (eventType.startsWith("v2.application.")) return handleApplicationEvent(orgId, eventType, event);
  if (eventType.startsWith("v2.account.")) return handleAccountEvent(orgId, eventType, event);
  if (eventType.startsWith("v2.payment.") || eventType.startsWith("v2.payment_intent.")
    || eventType.startsWith("v2.refund.") || eventType.startsWith("v2.reversal.")) {
    return handlePaymentEvent(orgId, eventType, event);
  }
  if (eventType.startsWith("v2.payout.")) return handlePayoutEvent(orgId, eventType, event);
  if (eventType.startsWith("v2.dispute.")) return handleDisputeEvent(orgId, eventType, event);
  // The event says something changed; what the account pays out to is read from Forward.
  if (eventType.startsWith("v2.bank_account.")) { await syncPayoutBank(orgId); return; }
  // Unknown v2.* families (payee, ...) are persisted only.
}

/**
 * In-process ingestion for the mock provider's synthesized events (and tests):
 * persist once per message id (replay and redelivery behave identically), then
 * dispatch in the caller. The HTTP webhook route stores and queues instead
 * (queueForwardEvent). Returns whether the message was new.
 */
export async function ingestForwardEvent(
  orgId: string,
  messageId: string,
  eventType: string,
  event: JsonObject,
  options: { provider?: string } = {}
): Promise<{ stored: boolean }> {
  const { stored, retry } = await storeForwardEvent(orgId, messageId, eventType, event, options);
  if (!stored && !retry) return { stored };
  try {
    await dispatchForwardEvent(orgId, eventType, event);
  } catch (error) {
    // Left unprocessed: the processor's redelivery runs it again.
    await markForwardEvent(orgId, messageId, { processed: false, last_error: String((error as Error)?.message || error).slice(0, 500), failed_at: new Date().toISOString() }).catch(() => null);
    throw error;
  }
  await markForwardEvent(orgId, messageId, { processed: true, processed_at: new Date().toISOString() });
  return { stored: true };
}

/** The inbox row for a stored event: organization and stored record id (the event itself stays in the record). */
function forwardInboxEventId(orgId: string, messageId: string) {
  return `${cleanText(orgId)}:${eventDocumentId(messageId)}`;
}

/**
 * Process one stored event. The stored record says whether it is done, so a repeat (a second
 * delivery, a drain after a processor stopped) changes nothing once it is marked processed; before
 * that, the handlers themselves tolerate a repeat, as they did for the processor's redeliveries.
 */
async function processForwardInboxRow(row: WebhookInboxRow) {
  const pointer = asObject(row.payload);
  const orgId = cleanText(pointer.organization_id);
  const messageId = cleanText(pointer.message_id);
  // Null only when the record is gone; a failed read throws and the row is tried again.
  const [document] = await readDocuments(orgId, PAYMENT_PROVIDER_EVENT_COLLECTION, [eventDocumentId(messageId)]);
  const stored = asObject(asObject(document).data);
  if (!cleanText(stored.id) || stored.processed === true) return;
  try {
    await dispatchForwardEvent(orgId, cleanText(stored.event_type), asObject(stored.event));
  } catch (error) {
    await markForwardEvent(orgId, messageId, {
      processed: false,
      attempts: Number(stored.attempts || 0) + 1,
      last_error: String((error as Error)?.message || error).slice(0, 500),
      failed_at: new Date().toISOString()
    }).catch(() => null);
    throw error;
  }
  await markForwardEvent(orgId, messageId, { processed: true, processed_at: new Date().toISOString() });
}

/**
 * One at a time: events for one payment (created, captured, refund) read and rewrite the same
 * records. A long lease because a handler may call Forward. Sixty attempts with the inbox's backoff
 * is most of a day, about as long as the processor's own redeliveries used to cover.
 */
const FORWARD_INBOX: WebhookInboxConfig = {
  provider: "forward",
  concurrency: 1,
  leaseMs: 5 * 60_000,
  maxAttempts: 60,
  process: processForwardInboxRow
};

/**
 * The webhook route's path: store the event once per message id and queue it for processing. Throws
 * when either write fails, so the route answers 5xx and the processor sends it again; a second
 * delivery of an event that is not processed yet queues it again (and makes a failed one due now).
 */
export async function queueForwardEvent(
  orgId: string,
  messageId: string,
  eventType: string,
  event: JsonObject,
  options: { provider?: string } = {}
): Promise<{ stored: boolean; queued: boolean }> {
  const { stored, retry } = await storeForwardEvent(orgId, messageId, eventType, event, options);
  if (!stored && !retry) return { stored: false, queued: false };
  const inboxEventId = forwardInboxEventId(orgId, messageId);
  const queued = await storeWebhookInboxEvent({
    provider: FORWARD_INBOX.provider,
    event_id: inboxEventId,
    event_type: eventType,
    provider_object_id: cleanText(asObject(event.data).id),
    payload: { organization_id: orgId, message_id: cleanText(messageId) },
    occurred_at: cleanText(event.timestamp || event.created_at)
  });
  if (!queued.created && retry) await requeueWebhookInboxEvent(FORWARD_INBOX.provider, inboxEventId);
  kickWebhookInbox(FORWARD_INBOX, inboxEventId);
  return { stored, queued: true };
}

/** Process waiting Forward events: new, due for another attempt, or left by a processor that stopped. */
export async function drainForwardWebhookInbox(options: { limit?: number; maxMs?: number } = {}) {
  return drainWebhookInbox(FORWARD_INBOX, options);
}

/** Generates a Svix-shaped message id for provider-synthesized (mock) events. */
export function generatedForwardMessageId() {
  return `mockmsg_${Date.now().toString(36)}${randomBytes(6).toString("hex")}`;
}

export const registerForwardWebhooks: FastifyPluginAsync = async (app) => {
  // Scoped raw-body parser so signature verification sees the exact bytes,
  // mirroring the Telnyx webhook registration in messaging/api.ts.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 512 * 1024 }, (_request, body, done) => done(null, body));
  startWebhookInboxRetryTimer(FORWARD_INBOX);

  app.post("/webhooks/forward", { bodyLimit: 512 * 1024 }, async (request, reply) => {
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from(String(request.body ?? ""));
    const headers = asObject(request.headers);
    // Forward signs with the Standard Webhooks headers (webhook-id,
    // webhook-timestamp, webhook-signature); Svix's own names are the same
    // scheme and are accepted too.
    const signed = (name: string) => headerValue(headers, `webhook-${name}`) || headerValue(headers, `svix-${name}`);
    const svixId = signed("id");
    const verification = verifyForwardWebhookSignature({
      id: svixId,
      timestamp: signed("timestamp"),
      body: rawBody,
      signatureHeader: signed("signature")
    });
    if (!verification.ok) {
      reply.code(401);
      return { ok: false, error: verification.reason };
    }
    let event: JsonObject;
    try {
      event = normalizeForwardEvent(asObject(JSON.parse(rawBody.toString("utf8"))));
    } catch {
      reply.code(400);
      return { ok: false, error: "invalid_json" };
    }
    const eventType = cleanText(event.type || event.event_type);
    if (!eventType) {
      reply.code(400);
      return { ok: false, error: "event_type_missing" };
    }
    const ids = forwardEventIds(event);
    // A payment-side event on an account several organizations share goes to
    // the one it names or whose records it refers to.
    const paymentSide = /^v2\.(payment|payment_intent|refund|reversal|dispute)\./.test(eventType);
    let resolved = await findOrganizationByForwardIds(ids, paymentSide ? {
      organizationId: cleanText(asObject(asObject(event.data).user_fields).organization_id),
      belongs: (orgId) => eventRefersToOrganization(orgId, asObject(event.data))
    } : {});
    if (!resolved && ids.external_account_id) {
      // A new account names our organization id before we know its id.
      const config = await getMerchantConfigForOps(ids.external_account_id).catch(() => null);
      if (config) resolved = { orgId: ids.external_account_id, config };
    }
    if (!resolved) {
      // Acknowledge so Forward stops retrying: the event is for a merchant we
      // have no config for yet (or ids arrive on a shape we don't map).
      request.log.warn({ event_type: eventType, svix_id: svixId }, "Forward webhook could not be routed to an organization.");
      return { ok: true, ignored: true, reason: "organization_unresolved" };
    }
    // Stored, then answered. Nothing is processed in this request: the event is processed from its
    // stored record afterwards and retried there, so Forward is not kept waiting and need not redeliver.
    try {
      const { stored } = await queueForwardEvent(resolved.orgId, svixId, eventType, event);
      if (!stored) return { ok: true, duplicate: true };
    } catch (error) {
      request.log.error({ event_type: eventType, svix_id: svixId, error: String((error as Error)?.message || error) }, "Forward webhook could not be stored; awaiting redelivery.");
      reply.code(500);
      return { ok: false, error: "storage_failed" };
    }
    return { ok: true, received: true, type: eventType };
  });
};
