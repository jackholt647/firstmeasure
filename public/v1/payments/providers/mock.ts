import { randomBytes } from "node:crypto";

import { badRequest, notFound } from "../../platform/errors.js";
import { readDocument, upsertDocument, type JsonObject } from "../../platform/storage.js";
import { getMerchantConfig } from "../merchant_config.js";
import { env } from "../../src/config/env.js";
import { generatedForwardMessageId, ingestForwardEvent } from "../webhooks_forward.js";
import type {
  ApplicationInput,
  BoardingApplicationStatus,
  CreateBusinessInput,
  CreatePaymentInput,
  CreatePaymentIntentInput,
  CreatePaymentMethodIntentInput,
  CreateRefundInput,
  CancelPaymentIntentInput,
  ListOptions,
  DisputeListOptions,
  MerchantBoardingAdapter,
  PaymentProviderAdapter,
  ProviderAccount,
  ProviderApplication,
  ProviderDispute,
  ProviderDisputeStatus,
  ProviderPayment,
  ProviderPaymentIntent,
  ProviderPaymentIntentStatus,
  ProviderPaymentMethod,
  ProviderPayout,
  ProviderPayoutStatus,
  ProviderProcessingPlan,
  ProviderRefund,
  ProviderMcc,
  SurchargeCalculation,
  SurchargeCalculationInput,
  UpdatePaymentMethodInput
} from "./types.js";

/**
 * In-process mock provider — implements both PaymentProviderAdapter and
 * MerchantBoardingAdapter with no network so the whole Forward integration is
 * drivable end-to-end before API keys exist. Provider state persists per org
 * in the `payment_provider_mock` collection, and every state transition
 * synthesizes the corresponding `v2.*` webhook events through the SAME
 * ingestion path the HTTP receiver uses (ingestForwardEvent), so idempotency,
 * replay, and the projection handlers behave identically to production.
 */

export const MOCK_PROVIDER = "mock";

export const MOCK_STATE_COLLECTION = "payment_provider_mock";
const MOCK_STATE_DOC_ID = "state";

/** Fee schedule per the plan doc §5a (sandbox portal recon, 2026-08-12). */
const FLAT_RATE_FEES = {
  card: { rate_bps: 2, auth_fee_cents: 30 },
  bank: { rate_bps: 25, cap_cents: 2_500, linking_fee_cents: 100, reject_fee_cents: 1_500, reversal_fee_cents: 1_500 },
  platform_fee_cents: 300,
  chargeback_fee_cents: 1_500,
  retrieval_fee_cents: 1_500
};

export const MOCK_INTERCHANGE_PLUS_PLAN_ID = "partppl_mock_interchange_plus";

/** Mock surcharge cap (3% card surcharge never exceeds this). */
export const MOCK_SURCHARGE_MAX_CENTS = 50_000;

export const MOCK_PROCESSING_PLANS: JsonObject[] = [
  {
    id: "partppl_3HpoNDtV6PtzrHasDxATGCIww6m",
    name: "Standard Flat Rate Plan - US",
    type: "flat_rate",
    country: "US",
    currency: "USD",
    fees: FLAT_RATE_FEES
  },
  {
    id: "partppl_3HpoagfDHkidHgm5jNA6Y0UhuAk",
    name: "Standard Flat Rate - CAN",
    type: "flat_rate",
    country: "CA",
    currency: "CAD",
    fees: FLAT_RATE_FEES
  },
  {
    // Synthetic — no interchange-plus plan exists in the real sandbox yet
    // (requested from the rep); this one lets the plan-switch UI be exercised.
    id: MOCK_INTERCHANGE_PLUS_PLAN_ID,
    name: "Interchange Plus (mock)",
    type: "interchange_plus",
    country: "US",
    currency: "USD",
    fees: {
      card: { interchange_pass_through: true, assumed_interchange_bps: 150, markup_bps: 20, auth_fee_cents: 10 },
      bank: FLAT_RATE_FEES.bank,
      platform_fee_cents: 300,
      chargeback_fee_cents: 1_500,
      retrieval_fee_cents: 1_500
    }
  }
];

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function cents(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function nowIso() {
  return new Date().toISOString();
}

const KSUID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Ids for the history a demo organization is given, shaped like Forward's own
 * (`pmt_3JsmBBRvxaV7aCtOnmXW9xQhqR9`: a prefix and a 27-character KSUID that
 * starts with the second it was made), so a demo shows no "_mock_" ids. Which
 * records are simulated is kept in the simulator's state (`history: true`),
 * never read from an id.
 */
export function forwardStyleId(prefix: string, at: Date = new Date()) {
  const seconds = Math.max(0, Math.floor(at.getTime() / 1000) - 1_400_000_000);
  const bytes = Buffer.concat([Buffer.from([(seconds >>> 24) & 255, (seconds >>> 16) & 255, (seconds >>> 8) & 255, seconds & 255]), randomBytes(16)]);
  let value = BigInt(`0x${bytes.toString("hex")}`);
  let text = "";
  while (value > 0n) {
    text = KSUID_ALPHABET[Number(value % 62n)] + text;
    value /= 62n;
  }
  return `${prefix}_${text.padStart(27, "0")}`;
}

function mockId(prefix: string) {
  return `${prefix}_mock_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
}

function addBusinessDays(from: Date, days: number) {
  const date = new Date(from);
  let remaining = days;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return date;
}

// --- State persistence -------------------------------------------------------

type MockState = {
  businesses: Record<string, JsonObject>;
  applications: Record<string, JsonObject>;
  accounts: Record<string, JsonObject>;
  bank_accounts: Record<string, JsonObject>;
  payment_intents: Record<string, JsonObject>;
  payments: Record<string, JsonObject>;
  refunds: Record<string, JsonObject>;
  payouts: Record<string, JsonObject>;
  payment_methods: Record<string, JsonObject>;
  disputes: Record<string, JsonObject>;
  portal_users: Record<string, JsonObject>;
  /** Idempotency-key memory: the same key returns the first result. */
  idempotency: Record<string, JsonObject>;
};

function emptyState(): MockState {
  return {
    businesses: {},
    applications: {},
    accounts: {},
    bank_accounts: {},
    payment_intents: {},
    payments: {},
    refunds: {},
    payouts: {},
    payment_methods: {},
    disputes: {},
    portal_users: {},
    idempotency: {}
  };
}

/** Mirrors Forward: a repeated idempotency key answers the original object. */
function rememberedId(state: MockState, key: string | undefined, kind: string) {
  const entry = cleanText(key) ? asObject(state.idempotency[cleanText(key)]) : {};
  return cleanText(entry.kind) === kind ? cleanText(entry.id) : "";
}

function remember(state: MockState, key: string | undefined, kind: string, id: string) {
  if (cleanText(key)) state.idempotency[cleanText(key)] = { kind, id, at: nowIso() };
}

async function readMockState(orgId: string): Promise<MockState> {
  const doc = await readDocument(orgId, MOCK_STATE_COLLECTION, MOCK_STATE_DOC_ID).catch(() => null);
  const data = asObject(asObject(doc).data);
  const state = emptyState();
  for (const key of Object.keys(state) as (keyof MockState)[]) {
    const stored = asObject(data[key]);
    const bucket: Record<string, JsonObject> = {};
    for (const [id, value] of Object.entries(stored)) bucket[id] = asObject(value);
    state[key] = bucket;
  }
  return state;
}

async function writeMockState(orgId: string, state: MockState) {
  await upsertDocument(orgId, MOCK_STATE_COLLECTION, {
    id: MOCK_STATE_DOC_ID,
    data: { id: MOCK_STATE_DOC_ID, ...state, updated_at: nowIso() },
    metadata: { kind: "payment_provider_mock", provider: MOCK_PROVIDER }
  }, { replace: true });
}

async function withMockState<T>(orgId: string, fn: (state: MockState) => Promise<T> | T): Promise<T> {
  const state = await readMockState(orgId);
  const result = await fn(state);
  await writeMockState(orgId, state);
  return result;
}

async function emitMockEvent(orgId: string, eventType: string, data: JsonObject) {
  await ingestForwardEvent(orgId, generatedForwardMessageId(), eventType, {
    type: eventType,
    provider: MOCK_PROVIDER,
    data: { ...data, provider: MOCK_PROVIDER },
    created_at: nowIso()
  }, { provider: MOCK_PROVIDER });
}

// --- Fee model ---------------------------------------------------------------

async function resolveMockPlanId(orgId: string, state: MockState) {
  const config = await getMerchantConfig(orgId).catch(() => null);
  const configured = cleanText(config?.forward.processing_plan_id);
  if (configured) return configured;
  const application = Object.values(state.applications)[0];
  return cleanText(asObject(application).processing_plan_id) || cleanText(asObject(MOCK_PROCESSING_PLANS[0]).id);
}

export function mockCardFeeCents(planId: string, amountCents: number) {
  const plan = MOCK_PROCESSING_PLANS.find((entry) => cleanText(entry.id) === cleanText(planId)) || asObject(MOCK_PROCESSING_PLANS[0]);
  const card = asObject(asObject(plan.fees).card);
  const rateBps = card.interchange_pass_through === true
    ? cents(card.assumed_interchange_bps) + cents(card.markup_bps)
    : cents(card.rate_bps);
  return Math.round(Math.max(0, amountCents) * rateBps / 10_000) + cents(card.auth_fee_cents);
}

// --- Simulated card outcomes -------------------------------------------------

const DECLINE_SUFFIXES: Array<{ suffix: string; category: string }> = [
  { suffix: "_declined", category: "generic_decline" },
  { suffix: "_cvv_fail", category: "cvv_failure" },
  { suffix: "_avs_fail", category: "avs_failure" },
  { suffix: "_insufficient", category: "insufficient_funds" },
  { suffix: "_expired", category: "expired_card" }
];

function declineCategoryFor(paymentMethodId: string) {
  const id = cleanText(paymentMethodId).toLowerCase();
  return DECLINE_SUFFIXES.find((entry) => id.endsWith(entry.suffix))?.category || "";
}

/**
 * Magic test card numbers for the mock provider (all Luhn-valid, mirroring
 * the industry-standard test PANs so the intake modal's client validation
 * passes). Tokenizing one of these yields a pm_mock_*<suffix> token whose
 * suffix drives the simulated charge outcome above. Any other Luhn-valid
 * number approves.
 *
 *   4242424242424242  approved (Visa)
 *   4000000000000002  generic_decline
 *   4000000000000127  cvv_failure
 *   4000000000000010  avs_failure
 *   4000000000009995  insufficient_funds
 *   4000000000000069  expired_card
 */
export const MOCK_MAGIC_CARDS: Array<{ number: string; suffix: string; category: string }> = [
  { number: "4000000000000002", suffix: "_declined", category: "generic_decline" },
  { number: "4000000000000127", suffix: "_cvv_fail", category: "cvv_failure" },
  { number: "4000000000000010", suffix: "_avs_fail", category: "avs_failure" },
  { number: "4000000000009995", suffix: "_insufficient", category: "insufficient_funds" },
  { number: "4000000000000069", suffix: "_expired", category: "expired_card" }
];

export function mockCardBrand(cardNumber: string) {
  const digits = cleanText(cardNumber).replace(/\D/g, "");
  if (/^3[47]/.test(digits)) return "Amex";
  if (/^(5[1-5]|2[2-7])/.test(digits)) return "Mastercard";
  if (/^6/.test(digits)) return "Discover";
  return "Visa";
}

// --- Mappers to provider-agnostic shapes ------------------------------------

function mapMockIntent(raw: JsonObject, state?: MockState): ProviderPaymentIntent {
  const latest = state
    ? Object.values(state.payments)
      .filter((payment) => cleanText(payment.payment_intent_id) === cleanText(raw.id))
      .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))[0]
    : undefined;
  return {
    id: cleanText(raw.id),
    status: cleanText(raw.status) as ProviderPaymentIntentStatus,
    amount_cents: cents(raw.amount),
    currency: cleanText(raw.currency || "USD").toUpperCase(),
    captured_cents: cents(raw.amount_captured),
    refunded_cents: cents(raw.amount_refunded),
    voided_cents: cents(raw.amount_voided),
    reference_id: cleanText(raw.reference_id),
    client_secret: cleanText(raw.client_secret),
    settlement_status: latest ? mockSettlementStatus(latest) : "",
    latest_payment: latest ? mapMockPayment(latest) : null,
    raw
  };
}

/** A mock payment settles when it joins a payout (Forward settles in batches). */
function mockSettlementStatus(payment: JsonObject) {
  return cleanText(payment.payout_id) ? "settled" : "unsettled";
}

function mapMockPayment(raw: JsonObject): ProviderPayment {
  const status = cleanText(raw.status);
  const known = ["captured", "authorized", "failed", "settled", "refunded", "voided", "processing", "pending", "rejected", "cancelled"];
  return {
    id: cleanText(raw.id),
    intent_id: cleanText(raw.payment_intent_id),
    status: (known.includes(status) ? status : "pending") as ProviderPayment["status"],
    amount_cents: cents(raw.amount),
    currency: cleanText(raw.currency || "USD").toUpperCase(),
    auth_code: cleanText(raw.auth_code),
    decline_reason: cleanText(raw.decline_category),
    decline_text: cleanText(raw.decline_category_text),
    rail: cleanText(raw.payment_rail_type) === "bank" ? "bank" : "card",
    settlement_status: mockSettlementStatus(raw),
    payment_method_id: cleanText(raw.payment_method_id),
    raw
  };
}

function mapMockPayout(raw: JsonObject): ProviderPayout {
  const status = cleanText(raw.status);
  const mapped: ProviderPayoutStatus = status === "completed" ? "paid" : status === "failed" ? "failed" : "pending";
  return {
    id: cleanText(raw.id),
    status: mapped,
    amount_cents: cents(raw.amount),
    currency: cleanText(raw.currency || "USD").toUpperCase(),
    arrival_date: cleanText(raw.expected_arrival_date),
    raw
  };
}

function mapMockDispute(raw: JsonObject): ProviderDispute {
  const status = cleanText(raw.status);
  const mapped: ProviderDisputeStatus = status === "contested" ? "under_review"
    : status === "accepted" ? "lost"
      : ["won", "lost", "closed"].includes(status) ? status as ProviderDisputeStatus
        : "open";
  return {
    id: cleanText(raw.id),
    payment_id: cleanText(raw.payment_id),
    status: mapped,
    amount_cents: cents(raw.amount),
    reason: cleanText(raw.reason),
    respond_by: cleanText(raw.respond_by),
    raw
  };
}

function mapMockApplication(raw: JsonObject): ProviderApplication {
  return {
    id: cleanText(raw.id),
    business_id: cleanText(raw.business_id),
    status: (cleanText(raw.status) || "DRAFT") as BoardingApplicationStatus,
    processing_plan_id: cleanText(raw.processing_plan_id),
    documents_requested: asArray(raw.documents_requested).map(asObject),
    raw
  };
}

function mapMockAccount(raw: JsonObject): ProviderAccount {
  return {
    id: cleanText(raw.id),
    business_id: cleanText(raw.business_id),
    external_account_id: cleanText(raw.external_account_id),
    processing_enabled: raw.processing_enabled === true,
    payouts_enabled: raw.payouts_enabled === true,
    status: cleanText(raw.status).toUpperCase() || (raw.processing_enabled === true ? "ACTIVE" : "BOARDING"),
    gateway_mid: cleanText(raw.mid),
    raw
  };
}

function mockPaymentMethod(raw: JsonObject): ProviderPaymentMethod {
  return {
    id: cleanText(raw.id),
    type: (cleanText(raw.type) === "bank" || cleanText(raw.type) === "ca_bank" ? cleanText(raw.type) : "card") as ProviderPaymentMethod["type"],
    brand: cleanText(raw.brand) || "Visa",
    last4: cleanText(raw.last4) || "4242",
    exp_month: cents(raw.exp_month) || 12,
    exp_year: cents(raw.exp_year) || new Date().getUTCFullYear() + 3,
    raw
  };
}

// --- Payments adapter --------------------------------------------------------

export function createMockAdapter(orgId: string): PaymentProviderAdapter {
  return {
    provider: MOCK_PROVIDER,
    async canCharge() { return true; },
    async createPaymentIntent(input: CreatePaymentIntentInput) {
      const { intent, created } = await withMockState(orgId, (state) => {
        const remembered = rememberedId(state, input.idempotency_key, "payment_intent");
        if (remembered && state.payment_intents[remembered]) return { intent: state.payment_intents[remembered], created: false };
        const id = mockId("pi");
        const record: JsonObject = {
          id,
          status: "created",
          amount: cents(input.amount_cents),
          currency: cleanText(input.currency || "USD").toUpperCase(),
          ...(input.merchant_amount_cents !== undefined ? { merchant_amount: cents(input.merchant_amount_cents) } : {}),
          reference_id: cleanText(input.reference_id),
          user_fields: asObject(input.user_fields),
          order_details: asObject(input.order_details),
          payment_method_types: input.payment_method_types?.length ? input.payment_method_types : ["card"],
          auto_capture: input.auto_capture !== false,
          description: cleanText(input.description),
          client_secret: `${id}_secret_${randomBytes(8).toString("hex")}`,
          amount_captured: 0,
          amount_refunded: 0,
          amount_voided: 0,
          created_at: nowIso()
        };
        state.payment_intents[id] = record;
        remember(state, input.idempotency_key, "payment_intent", id);
        return { intent: record, created: true };
      });
      if (created) {
        await emitMockEvent(orgId, "v2.payment_intent.created", {
          id: cleanText(intent.id),
          status: "created",
          amount: cents(intent.amount),
          currency: cleanText(intent.currency),
          reference_id: cleanText(intent.reference_id),
          user_fields: asObject(intent.user_fields)
        });
      }
      return mapMockIntent(intent);
    },
    async getPaymentIntent(intentId) {
      const state = await readMockState(orgId);
      const intent = state.payment_intents[cleanText(intentId)];
      if (!intent) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
      return mapMockIntent(intent, state);
    },
    async searchPaymentIntents(input) {
      const state = await readMockState(orgId);
      return Object.values(state.payment_intents)
        .filter((intent) => cleanText(intent.reference_id) === cleanText(input.reference_id))
        .map((intent) => mapMockIntent(intent, state));
    },
    async updatePaymentIntent(intentId, input) {
      const intent = await withMockState(orgId, (state) => {
        const record = state.payment_intents[cleanText(intentId)];
        if (!record) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
        if (cleanText(record.status) !== "created") throw badRequest("mock_intent_not_editable", "Only an unpaid payment intent can be changed.");
        if (input.amount_cents !== undefined) record.amount = cents(input.amount_cents);
        if (input.order_details) record.order_details = { ...asObject(record.order_details), ...asObject(input.order_details) };
        return record;
      });
      return mapMockIntent(intent);
    },
    async capturePaymentIntent(intentId, input = {}) {
      const intent = await withMockState(orgId, (state) => {
        const record = state.payment_intents[cleanText(intentId)];
        if (!record) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
        const captureAmount = input.amount_cents !== undefined ? cents(input.amount_cents) : cents(record.amount);
        record.status = "captured";
        record.amount_captured = captureAmount;
        for (const payment of Object.values(state.payments)) {
          if (cleanText(payment.payment_intent_id) === cleanText(intentId) && cleanText(payment.status) === "authorized") {
            payment.status = "captured";
          }
        }
        return record;
      });
      await emitMockEvent(orgId, "v2.payment_intent.captured", {
        id: cleanText(intent.id),
        status: "captured",
        amount: cents(intent.amount),
        reference_id: cleanText(intent.reference_id),
        user_fields: asObject(intent.user_fields)
      });
      return mapMockIntent(intent);
    },
    async cancelPaymentIntent(intentId, input: CancelPaymentIntentInput = {}) {
      // Mirrors Forward (live-verified 2026-10-19): cancelling an intent whose
      // payment is captured but unsettled voids that payment; a settled one
      // can only be refunded.
      const { intent, voided } = await withMockState(orgId, (state) => {
        const record = state.payment_intents[cleanText(intentId)];
        if (!record) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
        if (cleanText(record.status) === "cancelled") return { intent: record, voided: [] as JsonObject[] };
        const captured = Object.values(state.payments)
          .filter((payment) => cleanText(payment.payment_intent_id) === cleanText(intentId) && ["captured", "authorized", "pending"].includes(cleanText(payment.status)));
        if (captured.some((payment) => cleanText(payment.payout_id))) {
          throw badRequest("mock_intent_settled", "This payment has settled. Refund it instead of voiding it.");
        }
        let voidedCents = 0;
        for (const payment of captured) {
          payment.status = "voided";
          payment.amount_voided = cents(payment.amount) - cents(payment.amount_refunded);
          voidedCents += cents(payment.amount_voided);
        }
        record.status = "cancelled";
        record.cancellation_reason = cleanText(input.reason) || "requested_by_customer";
        record.amount_captured = 0;
        record.amount_voided = voidedCents;
        return { intent: record, voided: captured };
      });
      for (const payment of voided) {
        await emitMockEvent(orgId, "v2.payment.cancelled", {
          id: cleanText(payment.id),
          payment_intent_id: cleanText(intent.id),
          status: "voided",
          amount: cents(payment.amount),
          reference_id: cleanText(payment.reference_id),
          user_fields: asObject(payment.user_fields)
        });
      }
      await emitMockEvent(orgId, "v2.payment_intent.cancelled", {
        id: cleanText(intent.id),
        status: "cancelled",
        reference_id: cleanText(intent.reference_id),
        user_fields: asObject(intent.user_fields)
      });
      return mapMockIntent(intent);
    },
    async createPayment(intentId, input: CreatePaymentInput) {
      const result = await withMockState(orgId, async (state) => {
        const remembered = rememberedId(state, input.idempotency_key, "payment");
        if (remembered && state.payments[remembered]) {
          return { payment: state.payments[remembered], intent: state.payment_intents[cleanText(intentId)] || {}, replayed: true };
        }
        const intent = state.payment_intents[cleanText(intentId)];
        if (!intent) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
        if (["captured", "cancelled"].includes(cleanText(intent.status))) {
          throw badRequest("mock_intent_already_paid", "This payment intent is already paid or cancelled.");
        }
        const amount = input.amount_cents !== undefined ? cents(input.amount_cents) : cents(intent.amount);
        const declineCategory = declineCategoryFor(cleanText(input.payment_method_id));
        const method = asObject(state.payment_methods[cleanText(input.payment_method_id)]);
        const rail = cleanText(method.type) === "bank" ? "bank" : "card";
        const planId = await resolveMockPlanId(orgId, state);
        const fee = declineCategory ? 0 : mockCardFeeCents(planId, amount);
        const id = mockId("pay");
        const autoCapture = intent.auto_capture !== false;
        const payment: JsonObject = {
          id,
          payment_intent_id: cleanText(intent.id),
          payment_method_id: cleanText(input.payment_method_id),
          payment_rail_type: rail,
          // A bank debit is pending until it clears; a card captures now.
          status: declineCategory ? "failed" : rail === "bank" ? "pending" : autoCapture ? "captured" : "authorized",
          amount,
          currency: cleanText(intent.currency || "USD").toUpperCase(),
          fee,
          merchant_amount: Math.max(0, amount - fee),
          processing_plan_id: planId,
          auth_code: declineCategory ? "" : `A${randomBytes(3).toString("hex").toUpperCase()}`,
          decline_category: declineCategory,
          decline_category_text: declineCategory ? "Payment authorization failed" : "",
          reference_id: cleanText(input.reference_id) || cleanText(intent.reference_id),
          user_fields: asObject(intent.user_fields),
          order_details: { ...asObject(intent.order_details), ...asObject(input.order_details) },
          billing_details: asObject(input.billing_details),
          amount_refunded: 0,
          amount_voided: 0,
          payout_id: "",
          created_at: nowIso()
        };
        state.payments[id] = payment;
        remember(state, input.idempotency_key, "payment", id);
        if (!declineCategory) {
          intent.status = rail === "bank" ? "pending" : autoCapture ? "captured" : "uncaptured";
          intent.amount_captured = autoCapture && rail !== "bank" ? amount : 0;
        }
        return { payment, intent, replayed: false };
      });
      const { payment, intent, replayed } = result;
      if (replayed) return mapMockPayment(payment);
      const eventBase = {
        id: cleanText(payment.id),
        payment_intent_id: cleanText(payment.payment_intent_id),
        amount: cents(payment.amount),
        currency: cleanText(payment.currency),
        fee: cents(payment.fee),
        merchant_amount: cents(payment.merchant_amount),
        payment_rail_type: cleanText(payment.payment_rail_type),
        reference_id: cleanText(payment.reference_id),
        user_fields: asObject(payment.user_fields)
      };
      if (cleanText(payment.decline_category)) {
        await emitMockEvent(orgId, "v2.payment.failed", {
          ...eventBase,
          status: "failed",
          decline_category: cleanText(payment.decline_category)
        });
      } else {
        await emitMockEvent(orgId, "v2.payment.created", { ...eventBase, status: cleanText(payment.status) });
        if (cleanText(payment.status) === "captured") {
          await emitMockEvent(orgId, "v2.payment.captured", { ...eventBase, status: "captured" });
          await emitMockEvent(orgId, "v2.payment_intent.captured", {
            id: cleanText(intent.id),
            status: "captured",
            amount: cents(intent.amount),
            reference_id: cleanText(intent.reference_id),
            user_fields: asObject(intent.user_fields)
          });
        }
      }
      return mapMockPayment(payment);
    },
    async createRefund(intentId, input: CreateRefundInput = {}) {
      const { refund, replayed } = await withMockState(orgId, (state) => {
        const remembered = rememberedId(state, input.idempotency_key, "refund");
        if (remembered && state.refunds[remembered]) return { refund: state.refunds[remembered], replayed: true };
        const intent = state.payment_intents[cleanText(intentId)];
        if (!intent) throw notFound("mock_intent_not_found", "Mock payment intent was not found.");
        const payment = Object.values(state.payments)
          .find((entry) => cleanText(entry.payment_intent_id) === cleanText(intentId) && ["captured", "settled"].includes(cleanText(entry.status)));
        if (!payment) throw badRequest("mock_payment_not_refundable", "No captured mock payment exists for this intent.");
        const remaining = Math.max(0, cents(payment.amount) - cents(payment.amount_refunded));
        const amount = input.amount_cents !== undefined ? cents(input.amount_cents) : remaining;
        if (amount <= 0 || amount > remaining) throw badRequest("mock_refund_amount_invalid", "Refund amount exceeds the refundable balance.");
        // A refund of a demo organization's history looks like Forward's, dated now.
        const id = intent.history === true ? forwardStyleId("ref") : mockId("ref");
        const record: JsonObject = {
          id,
          payment_id: cleanText(payment.id),
          payment_intent_id: cleanText(intent.id),
          status: "succeeded",
          amount,
          currency: cleanText(payment.currency),
          reason: cleanText(input.reason),
          reference_id: cleanText(intent.reference_id),
          user_fields: asObject(intent.user_fields),
          created_at: nowIso()
        };
        state.refunds[id] = record;
        remember(state, input.idempotency_key, "refund", id);
        payment.amount_refunded = cents(payment.amount_refunded) + amount;
        intent.amount_refunded = cents(intent.amount_refunded) + amount;
        return { refund: record, replayed: false };
      });
      if (!replayed) {
        await emitMockEvent(orgId, "v2.refund.created", {
          id: cleanText(refund.id),
          payment_id: cleanText(refund.payment_id),
          payment_intent_id: cleanText(refund.payment_intent_id),
          amount: cents(refund.amount),
          currency: cleanText(refund.currency),
          reason: cleanText(refund.reason),
          reference_id: cleanText(refund.reference_id),
          user_fields: asObject(refund.user_fields)
        });
      }
      return {
        id: cleanText(refund.id),
        payment_id: cleanText(refund.payment_id),
        status: "succeeded",
        amount_cents: cents(refund.amount),
        raw: refund
      } satisfies ProviderRefund;
    },
    async getRefund(refundId) {
      const state = await readMockState(orgId);
      const refund = state.refunds[cleanText(refundId)];
      if (!refund) throw notFound("mock_refund_not_found", "Mock refund was not found.");
      return {
        id: cleanText(refund.id),
        payment_id: cleanText(refund.payment_id),
        status: "succeeded",
        amount_cents: cents(refund.amount),
        raw: refund
      } satisfies ProviderRefund;
    },
    async getPayment(paymentId) {
      const state = await readMockState(orgId);
      const payment = state.payments[cleanText(paymentId)];
      if (!payment) throw notFound("mock_payment_not_found", "Mock payment was not found.");
      return mapMockPayment(payment);
    },
    async listPayouts(_options: ListOptions = {}) {
      const state = await readMockState(orgId);
      return Object.values(state.payouts)
        .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))
        .map(mapMockPayout);
    },
    async getPayout(payoutId) {
      const state = await readMockState(orgId);
      const payout = state.payouts[cleanText(payoutId)];
      if (!payout) throw notFound("mock_payout_not_found", "Mock payout was not found.");
      return mapMockPayout(payout);
    },
    async listPayoutTransactions(payoutId) {
      const state = await readMockState(orgId);
      return asArray(state.payouts[cleanText(payoutId)]?.payment_ids).flatMap((id) => {
        const payment = state.payments[cleanText(id)];
        if (!payment) return [];
        const line = (source_type: string, source_id: string, amount: number) => ({ id: `tx_${source_id}`, source_type, source_id, root_source_id: cleanText(payment.id), amount_cents: amount, updated_at: cleanText(payment.created_at), raw: {} });
        return [line("payment", cleanText(payment.id), cents(payment.amount)), line("fee", `fee_${cleanText(payment.id)}`, -cents(payment.fee))];
      });
    },
    // The simulator tells us everything as it happens: there is nothing it could have missed.
    async listPaymentIntents() { return []; },
    async listRefundTransactions() { return []; },
    async listReversals() { return []; },
    async getBalances() {
      const state = await readMockState(orgId);
      const pending = Object.values(state.payments)
        .filter((payment) => cleanText(payment.status) === "captured" && !cleanText(payment.payout_id))
        .reduce((sum, payment) => sum + Math.max(0, cents(payment.merchant_amount) - cents(payment.amount_refunded)), 0);
      return [{ currency: "USD", available_cents: 0, pending_cents: pending, raw: { pending } }];
    },
    async listDisputes(options: DisputeListOptions = {}) {
      const state = await readMockState(orgId);
      // Pages like Forward: newest first, `starting_after` a dispute id.
      const all = Object.values(state.disputes)
        .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))
        .filter((entry) => !cleanText(options.status) || cleanText(entry.status) === cleanText(options.status));
      const after = cleanText(options.starting_after);
      const start = after ? all.findIndex((entry) => cleanText(entry.id) === after) + 1 : 0;
      const limit = options.limit !== undefined ? Math.max(1, Math.round(options.limit)) : all.length;
      return all.slice(start, start + limit).map(mapMockDispute);
    },
    async getDispute(disputeId) {
      const state = await readMockState(orgId);
      const dispute = state.disputes[cleanText(disputeId)];
      if (!dispute) throw notFound("mock_dispute_not_found", "Mock dispute was not found.");
      return mapMockDispute(dispute);
    },
    async calculateSurcharge(input: SurchargeCalculationInput) {
      // Mock surcharge model: 3% on cards capped at $500.00, $0 on bank rails
      // (identified by a bank/ach payment_method hint). Real providers own
      // state-compliance logic; the cap exercises the "respect a max" path.
      const amount = Math.max(0, cents(input.amount_cents));
      const method = cleanText(input.payment_method_id).toLowerCase();
      const isBank = method.includes("bank") || method.includes("ach");
      const surcharge = isBank ? 0 : Math.min(Math.round(amount * 0.03), MOCK_SURCHARGE_MAX_CENTS);
      return {
        amount_cents: amount,
        surcharge_cents: surcharge,
        total_cents: amount + surcharge,
        raw: { mock: true, rate: isBank ? 0 : 0.03, max_cents: MOCK_SURCHARGE_MAX_CENTS }
      } satisfies SurchargeCalculation;
    },
    async createPaymentMethodIntent(input: CreatePaymentMethodIntentInput = {}) {
      // Direct server-side "tokenization" is a MOCK-ONLY convenience: derive
      // brand + last4, map magic numbers to decline-suffixed tokens, and
      // DISCARD the PAN/CVC — the stored record is built exclusively from the
      // whitelisted fields below, never by spreading the input.
      const card = asObject(input.card);
      const bank = asObject(input.bank);
      const type = cleanText(input.type) || (Object.keys(bank).length ? "bank" : "card");
      const cardDigits = cleanText(card.number).replace(/\D/g, "");
      const magic = MOCK_MAGIC_CARDS.find((entry) => entry.number === cardDigits);
      const record = await withMockState(orgId, (state) => {
        const id = mockId("pmi");
        const paymentMethodId = `${mockId("pm")}${magic ? magic.suffix : ""}`;
        state.payment_methods[paymentMethodId] = {
          id: paymentMethodId,
          type,
          brand: type === "card" ? mockCardBrand(cardDigits || "4242") : "Bank",
          last4: (type === "card"
            ? cardDigits.slice(-4)
            : cleanText(bank.account).replace(/\D/g, "").slice(-4)) || "4242",
          exp_month: cents(card.exp_month) || 12,
          exp_year: cents(card.exp_year) || new Date().getUTCFullYear() + 3,
          ...(type !== "card" ? { account_type: cleanText(bank.account_type) || "checking" } : {}),
          holder_name: cleanText(card.name || bank.name),
          billing_details: asObject(input.billing_details),
          user_fields: asObject(input.user_fields),
          created_at: nowIso()
        };
        return {
          id,
          status: "succeeded",
          client_secret: `pmi_secret_${randomBytes(8).toString("hex")}`,
          payment_method_id: paymentMethodId
        };
      });
      return { ...record, raw: { ...record, mock: true } };
    },
    async getPaymentMethod(paymentMethodId) {
      const state = await readMockState(orgId);
      return mockPaymentMethod(state.payment_methods[cleanText(paymentMethodId)] || { id: cleanText(paymentMethodId) });
    },
    async updatePaymentMethod(paymentMethodId, input: UpdatePaymentMethodInput) {
      const record = await withMockState(orgId, (state) => {
        const existing = asObject(state.payment_methods[cleanText(paymentMethodId)]);
        const next: JsonObject = {
          ...existing,
          id: cleanText(paymentMethodId),
          ...(input.billing_details ? { billing_details: { ...asObject(existing.billing_details), ...input.billing_details } } : {}),
          ...(input.exp_month !== undefined ? { exp_month: cents(input.exp_month) } : {}),
          ...(input.exp_year !== undefined ? { exp_year: cents(input.exp_year) } : {}),
          updated_at: nowIso()
        };
        state.payment_methods[cleanText(paymentMethodId)] = next;
        return next;
      });
      return mockPaymentMethod(record);
    }
  };
}

// --- Boarding adapter --------------------------------------------------------

export function createMockBoardingAdapter(orgId: string): MerchantBoardingAdapter {
  const createPortalUser: MerchantBoardingAdapter["createPortalUser"] = async (input) => {
    const record = await withMockState(orgId, (state) => {
      const id = mockId("user");
      const fullName = cleanText(input.name);
      const [firstName, ...restName] = fullName.split(/\s+/);
      const user: JsonObject = {
        id,
        type: "BUSINESS",
        first_name: cleanText(input.first_name || firstName) || "Merchant",
        last_name: cleanText(input.last_name || restName.join(" ")) || "User",
        email: cleanText(input.email).toLowerCase(),
        business_id: cleanText(input.business_id),
        status: "ACTIVE",
        created_at: nowIso()
      };
      state.portal_users[id] = user;
      return user;
    });
    return {
      id: cleanText(record.id),
      email: cleanText(record.email),
      first_name: cleanText(record.first_name),
      last_name: cleanText(record.last_name),
      status: cleanText(record.status),
      raw: record
    };
  };
  return {
    provider: MOCK_PROVIDER,
    async createBusiness(input: CreateBusinessInput) {
      const record = await withMockState(orgId, (state) => {
        const id = mockId("biz");
        const business: JsonObject = {
          id,
          name: cleanText(input.name),
          email: cleanText(input.email),
          phone: cleanText(input.phone),
          created_at: nowIso()
        };
        state.businesses[id] = business;
        return business;
      });
      return { id: cleanText(record.id), name: cleanText(record.name), raw: record };
    },
    async createApplication(input: ApplicationInput) {
      const record = await withMockState(orgId, (state) => {
        const id = `app_mock_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
        const application: JsonObject = {
          id,
          business_id: cleanText(input.business_id),
          status: "DRAFT",
          processing_plan_id: cleanText(input.processing_plan_id),
          external_account_id: cleanText(input.external_account_id),
          company: asObject(input.company),
          address: asObject(input.address),
          owners: asArray(input.owners).map(asObject),
          volumes: asObject(input.volumes),
          user_fields: asObject(input.user_fields),
          documents_requested: [],
          created_at: nowIso()
        };
        state.applications[id] = application;
        return application;
      });
      await emitMockEvent(orgId, "v2.application.created", {
        id: cleanText(record.id),
        status: "DRAFT",
        business_id: cleanText(record.business_id),
        processing_plan_id: cleanText(record.processing_plan_id)
      });
      return mapMockApplication(record);
    },
    async updateApplication(applicationId, input: ApplicationInput) {
      const record = await withMockState(orgId, (state) => {
        const application = state.applications[cleanText(applicationId)];
        if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
        if (!["DRAFT", "NEED_INFORMATION"].includes(cleanText(application.status))) {
          throw badRequest("mock_application_not_editable", "Only draft or need-information applications can be updated.");
        }
        if (cleanText(input.business_id)) application.business_id = cleanText(input.business_id);
        if (cleanText(input.processing_plan_id)) application.processing_plan_id = cleanText(input.processing_plan_id);
        if (cleanText(input.external_account_id)) application.external_account_id = cleanText(input.external_account_id);
        if (input.company) application.company = { ...asObject(application.company), ...input.company };
        if (input.address) application.address = { ...asObject(application.address), ...input.address };
        if (input.owners) application.owners = asArray(input.owners).map(asObject);
        if (input.volumes) application.volumes = { ...asObject(application.volumes), ...input.volumes };
        if (input.user_fields) application.user_fields = { ...asObject(application.user_fields), ...input.user_fields };
        application.updated_at = nowIso();
        return application;
      });
      await emitMockEvent(orgId, "v2.application.updated", {
        id: cleanText(record.id),
        status: cleanText(record.status),
        processing_plan_id: cleanText(record.processing_plan_id)
      });
      return mapMockApplication(record);
    },
    async getApplication(applicationId) {
      const state = await readMockState(orgId);
      const application = state.applications[cleanText(applicationId)];
      if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
      return mapMockApplication(application);
    },
    async submitApplication(applicationId) {
      // Mirrors Forward's partner reality loosely: the mock keeps API submit
      // working (it validates + transitions), but the org-facing flow goes
      // through generateApplicationLink + the "hosted_submit" advance op —
      // this method is only for partner-capability-enabled integrations.
      const record = await withMockState(orgId, (state) => {
        const application = state.applications[cleanText(applicationId)];
        if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
        application.status = "UNDER_REVIEW";
        application.submitted_at = nowIso();
        return application;
      });
      await emitMockEvent(orgId, "v2.application.submitted", {
        id: cleanText(record.id),
        status: "UNDER_REVIEW",
        processing_plan_id: cleanText(record.processing_plan_id)
      });
      return mapMockApplication(record);
    },
    async generateApplicationLink(applicationId) {
      // Same wire semantics as Forward's POST /applications/{id}/link:
      // { link_id, uri, expiration_date, expired } with a 14-day expiry, and
      // each call mints a fresh link. The latest link is stamped onto the
      // application (Forward echoes application_link_id/uri on GET).
      const record = await withMockState(orgId, (state) => {
        const application = state.applications[cleanText(applicationId)];
        if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
        const linkId = mockId("aapplink");
        const expiration = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
        const link: JsonObject = {
          link_id: linkId,
          uri: `https://application.mock.local/${linkId}`,
          expiration_date: expiration,
          expired: false
        };
        application.application_link_id = linkId;
        application.application_link_uri = link.uri;
        application.application_link_expiration_date = expiration;
        return link;
      });
      return {
        id: cleanText(record.link_id),
        url: cleanText(record.uri),
        expires_at: cleanText(record.expiration_date),
        expired: false,
        raw: record
      };
    },
    createPortalUser,
    async ensurePortalUser(input) {
      const email = cleanText(input.email).toLowerCase();
      const state = await readMockState(orgId);
      const existing = Object.values(state.portal_users).find((user) => cleanText(user.email).toLowerCase() === email);
      if (existing) {
        return {
          id: cleanText(existing.id),
          email: cleanText(existing.email),
          first_name: cleanText(existing.first_name),
          last_name: cleanText(existing.last_name),
          status: cleanText(existing.status),
          raw: existing
        };
      }
      return createPortalUser(input);
    },
    async generatePortalLoginUrl(userId) {
      const state = await readMockState(orgId);
      const user = state.portal_users[cleanText(userId)];
      if (!user) throw notFound("mock_portal_user_not_found", "Mock merchant-portal user was not found.");
      // Single-use magic link shape mirroring the live portal domain layout.
      return {
        user_id: cleanText(user.id),
        url: `https://portal.mock.local/auth/magic-link?code=${randomBytes(16).toString("hex")}`,
        raw: { id: cleanText(user.id), mock: true }
      };
    },
    async listProcessingPlans(_options: ListOptions = {}) {
      return MOCK_PROCESSING_PLANS.map((plan) => ({
        id: cleanText(plan.id),
        name: cleanText(plan.name),
        raw: plan
      } satisfies ProviderProcessingPlan));
    },
    async listMccs() {
      // The two MCCs our Forward partner account is approved for (portal
      // recon 2026-08-12): roofing/siding contractors and building materials.
      return [
        { code: "1761", description: "Roofing, Siding, and Sheet Metal Work Contractors", active: true },
        { code: "5039", description: "Construction Materials (Not Elsewhere Classified)", active: true }
      ] satisfies ProviderMcc[];
    },
    async getAccount(accountId) {
      const state = await readMockState(orgId);
      const account = state.accounts[cleanText(accountId)];
      if (!account) throw notFound("mock_account_not_found", "Mock account was not found.");
      return mapMockAccount(account);
    },
    async listAccounts(_options: ListOptions & { business_id?: string } = {}) {
      const state = await readMockState(orgId);
      return Object.values(state.accounts).map(mapMockAccount);
    },
    async listBankAccounts(options: ListOptions & { business_id?: string } = {}) {
      const state = await readMockState(orgId);
      return Object.values(state.bank_accounts)
        .filter((raw) => !cleanText(options.business_id) || cleanText(raw.business_id) === cleanText(options.business_id))
        .map((raw) => ({
        id: cleanText(raw.bank_account_id || raw.id),
        business_id: cleanText(raw.business_id),
        name: cleanText(raw.bank_account_name || raw.bank_name),
        mask: cleanText(raw.bank_account_mask || raw.last4),
        validation_status: cleanText(raw.validation_status || raw.status),
        verification_status: cleanText(raw.verification_status),
        status: cleanText(raw.bank_account_status || raw.status),
        active: raw.bank_account_active === true || cleanText(raw.bank_account_status || raw.status) === "ACTIVE",
        country: cleanText(raw.country),
        created_at: cleanText(raw.created_at),
        updated_at: cleanText(raw.updated_at),
        removed_at: cleanText(raw.removed_at),
        needs_info_comments: cleanText(raw.needs_info_comments),
        needs_info_documents: asArray(raw.needs_info_documents).map(asObject),
        bank_name: cleanText(raw.bank_account_name || raw.bank_name),
        last4: cleanText(raw.bank_account_mask || raw.last4).replace(/\D/g, "").slice(-4),
        raw
      }));
    }
  };
}

// --- Test-only advance mechanism --------------------------------------------

const ADVANCE_UNDERWRITING_TARGETS = ["APPROVED", "NEED_INFORMATION", "DECLINED"];

/**
 * Underwriting/settlement simulation behind
 * POST /organizations/:orgId/merchant-mock/advance. Ops:
 * - underwriting (default): {application_id, to, documents_requested?} —
 *   transitions the application; approval creates the mock account
 *   (processing then payouts enabled) and a verified bank account.
 * - link_bank: {validation_status?} — links a payout bank account (VALIDATED by
 *   default); `underwriting` with `bank_linked: false` approves without one.
 * - hosted_submit: {application_id?} — simulates the merchant COMPLETING
 *   Forward's hosted application workflow (signatures included): transitions
 *   DRAFT/NEED_INFORMATION -> UNDER_REVIEW and synthesizes
 *   v2.application.submitted through the shared event path, exactly as the
 *   real webhook would arrive after a hosted-form completion.
 * - settle: batches all captured-but-unsettled mock payments into a payout
 *   (~2 business days out) and completes it.
 * - dispute: {payment_id, amount_cents?, reason?} — opens a mock dispute.
 * - orphan_payment: {amount_cents?} — synthesizes a captured provider payment
 *   with NO local reference so the webhook projection writes an unmatched
 *   shadow record (drives the reconciliation queue).
 * Every transition synthesizes the matching v2.* events through the shared
 * webhook ingestion path.
 */
export async function advanceMockMerchant(orgId: string, input: JsonObject) {
  const config = await getMerchantConfig(orgId).catch(() => null);
  if (cleanText(config?.provider) !== MOCK_PROVIDER) {
    throw badRequest("merchant_provider_not_mock", "The mock advance route requires the organization's merchant provider to be \"mock\".");
  }
  const op = cleanText(input.op) || "underwriting";
  if (op === "underwriting") return advanceUnderwriting(orgId, input);
  if (op === "hosted_submit") return hostedSubmitMockApplication(orgId, input);
  if (op === "link_bank") return linkMockBank(orgId, input);
  if (op === "settle") return settleMockPayments(orgId);
  if (op === "dispute") return openMockDispute(orgId, input);
  if (op === "orphan_payment") return createOrphanMockPayment(orgId, input);
  if (op === "bank_clear" || op === "bank_fail") return finishMockBankPayments(orgId, op === "bank_clear", input);
  throw badRequest("mock_advance_op_invalid", "Supported mock advance ops: underwriting, hosted_submit, link_bank, settle, dispute, orphan_payment, bank_clear, bank_fail.");
}

/**
 * Finishes pending bank debits the way the bank does days later: bank_clear
 * captures them, bank_fail returns them (R01). The same v2.payment.* events
 * Forward sends flow through the shared ingestion path.
 */
async function finishMockBankPayments(orgId: string, cleared: boolean, input: JsonObject) {
  const only = cleanText(input.provider_payment_id);
  const finished = await withMockState(orgId, (state) => {
    const pending = Object.values(state.payments)
      .filter((payment) => cleanText(payment.payment_rail_type) === "bank" && cleanText(payment.status) === "pending")
      .filter((payment) => !only || cleanText(payment.id) === only);
    if (!pending.length) throw badRequest("mock_no_pending_bank_payments", "There are no pending mock bank payments.");
    for (const payment of pending) {
      payment.status = cleared ? "captured" : "failed";
      if (!cleared) {
        payment.return_code = "R01";
        payment.failure_message = "R01: Insufficient funds";
      }
      const intent = state.payment_intents[cleanText(payment.payment_intent_id)];
      if (intent) {
        intent.status = cleared ? "captured" : "created";
        intent.amount_captured = cleared ? cents(payment.amount) : 0;
      }
    }
    return pending.map((payment) => ({ ...payment }));
  });
  for (const payment of finished) {
    await emitMockEvent(orgId, cleared ? "v2.payment.captured" : "v2.payment.failed", {
      id: cleanText(payment.id),
      payment_intent_id: cleanText(payment.payment_intent_id),
      status: cleared ? "captured" : "failed",
      amount: cents(payment.amount),
      payment_rail_type: "bank",
      reference_id: cleanText(payment.reference_id),
      user_fields: asObject(payment.user_fields),
      ...(cleared ? {} : { return_code: "R01", failure_message: "R01: Insufficient funds" })
    });
  }
  return { payments: finished.map((payment) => ({ id: cleanText(payment.id), status: cleanText(payment.status), amount_cents: cents(payment.amount) })) };
}

/**
 * Simulates the merchant finishing Forward's HOSTED application workflow —
 * the only submission path available to partners without the API-submit
 * capability. The application transitions to UNDER_REVIEW and the same
 * v2.application.submitted event the live webhook would deliver flows through
 * the shared ingestion path.
 */
async function hostedSubmitMockApplication(orgId: string, input: JsonObject) {
  const record = await withMockState(orgId, (state) => {
    const requestedId = cleanText(input.application_id);
    const application = requestedId
      ? state.applications[requestedId]
      : Object.values(state.applications).sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))[0];
    if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
    if (!["DRAFT", "NEED_INFORMATION"].includes(cleanText(application.status))) {
      throw badRequest("mock_application_not_submittable", "Only draft or need-information applications can be submitted from the hosted workflow.");
    }
    application.status = "UNDER_REVIEW";
    application.submitted_at = nowIso();
    application.submitted_via = "hosted_application";
    application.terms_accepted = true;
    application.documents_requested = [];
    return application;
  });
  await emitMockEvent(orgId, "v2.application.submitted", {
    id: cleanText(record.id),
    status: "UNDER_REVIEW",
    processing_plan_id: cleanText(record.processing_plan_id),
    submitted_via: "hosted_application"
  });
  return { application: mapMockApplication(record) };
}

async function advanceUnderwriting(orgId: string, input: JsonObject) {
  const to = cleanText(input.to).toUpperCase();
  if (!ADVANCE_UNDERWRITING_TARGETS.includes(to)) {
    throw badRequest("mock_advance_target_invalid", "Underwriting can advance to APPROVED, NEED_INFORMATION, or DECLINED.");
  }
  const result = await withMockState(orgId, (state) => {
    const requestedId = cleanText(input.application_id);
    const application = requestedId
      ? state.applications[requestedId]
      : Object.values(state.applications).sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))[0];
    if (!application) throw notFound("mock_application_not_found", "Mock application was not found.");
    application.status = to;
    application.documents_requested = to === "NEED_INFORMATION" ? asArray(input.documents_requested).map(asObject) : [];
    application.updated_at = nowIso();
    let account: JsonObject | null = null;
    let bankAccount: JsonObject | null = null;
    // `payouts_enabled: false` approves with payouts still off at the
    // processor (the gap the onboarding attention entry reports).
    const payoutsOn = input.payouts_enabled !== false;
    // `bank_linked: false` approves with no bank account, as when the company skips Forward's bank step.
    const bankLinked = input.bank_linked !== false;
    if (to === "APPROVED") {
      account = Object.values(state.accounts).find((entry) => cleanText(entry.application_id) === cleanText(application.id)) || null;
      if (!account) {
        const accountId = mockId("acct");
        const bankAccountId = mockId("ba");
        account = {
          id: accountId,
          business_id: cleanText(application.business_id),
          application_id: cleanText(application.id),
          external_account_id: cleanText(application.external_account_id),
          processing_plan_id: cleanText(application.processing_plan_id),
          processing_enabled: true,
          payouts_enabled: payoutsOn,
          bank_account_id: bankLinked ? bankAccountId : null,
          created_at: nowIso()
        };
        state.accounts[accountId] = account;
        if (bankLinked) bankAccount = {
          bank_account_id: bankAccountId,
          business_id: cleanText(application.business_id),
          account_id: accountId,
          bank_account_name: "Mock Bank",
          bank_account_mask: "****6789",
          validation_status: "VALIDATED",
          verification_status: "AUTOMATICALLY_VERIFIED",
          bank_account_status: "ACTIVE",
          bank_account_active: true,
          country: "US",
          created_at: nowIso(),
          updated_at: nowIso()
        };
        if (bankAccount) state.bank_accounts[bankAccountId] = bankAccount;
      }
    }
    return { application, account, bankAccount, payoutsOn };
  });

  const { application, account, payoutsOn } = result;
  const applicationEventType = to === "APPROVED" ? "v2.application.approved"
    : to === "NEED_INFORMATION" ? "v2.application.need_information"
      : "v2.application.manually_declined";
  await emitMockEvent(orgId, applicationEventType, {
    id: cleanText(application.id),
    status: to,
    processing_plan_id: cleanText(application.processing_plan_id),
    ...(to === "NEED_INFORMATION" ? { documents_requested: asArray(application.documents_requested).map(asObject) } : {})
  });
  if (to === "APPROVED" && account) {
    // Account comes online in the documented order: created (processing on),
    // then payouts enabled — two events so the tracker sees both edges.
    await emitMockEvent(orgId, "v2.account.created", {
      id: cleanText(account.id),
      application_id: cleanText(account.application_id),
      business_id: cleanText(account.business_id),
      external_account_id: cleanText(account.external_account_id),
      processing_enabled: true,
      payouts_enabled: false
    });
    if (payoutsOn) await emitMockEvent(orgId, "v2.account.payouts_enabled", {
      id: cleanText(account.id),
      processing_enabled: true,
      payouts_enabled: true
    });
  }
  return {
    application: mapMockApplication(application),
    ...(account ? { account: mapMockAccount(account) } : {})
  };
}

/** The company links a bank account on the processor's page. `validation_status` other than VALIDATED leaves it waiting, asked about or refused. */
async function linkMockBank(orgId: string, input: JsonObject) {
  const validation = cleanText(input.validation_status).toUpperCase() || "VALIDATED";
  const bank = await withMockState(orgId, (state) => {
    const account = Object.values(state.accounts).at(-1);
    if (!account) throw badRequest("mock_account_missing", "Approve the mock application first.");
    const id = mockId("ba"), now = nowIso(), done = validation === "VALIDATED";
    const bank: JsonObject = { bank_account_id: id, business_id: cleanText(account.business_id), account_id: cleanText(account.id), bank_account_name: "Mock Checking", bank_account_mask: "4321",
      validation_status: validation, verification_status: done ? "AUTOMATICALLY_VERIFIED" : "PENDING", bank_account_status: done ? "ACTIVE" : "PENDING", bank_account_active: done, country: "US", created_at: now, updated_at: now };
    state.bank_accounts[id] = bank;
    if (done) account.bank_account_id = id;
    return bank;
  });
  await emitMockEvent(orgId, "v2.bank_account.updated", { id: cleanText(bank.bank_account_id), business_id: cleanText(bank.business_id), validation_status: validation });
  return { bank_account: bank };
}

async function settleMockPayments(orgId: string) {
  const payout = await withMockState(orgId, (state) => {
    const unsettled = Object.values(state.payments)
      .filter((payment) => cleanText(payment.status) === "captured" && !cleanText(payment.payout_id));
    if (!unsettled.length) throw badRequest("mock_nothing_to_settle", "There are no captured, unsettled mock payments to sweep.");
    const id = mockId("po");
    const amount = unsettled.reduce((sum, payment) => sum + Math.max(0, cents(payment.merchant_amount) - cents(payment.amount_refunded)), 0);
    const fee = unsettled.reduce((sum, payment) => sum + Math.max(0, cents(payment.fee)), 0);
    const record: JsonObject = {
      id,
      status: "created",
      amount,
      fee,
      currency: cleanText(asObject(unsettled[0]).currency || "USD").toUpperCase(),
      expected_arrival_date: addBusinessDays(new Date(), 2).toISOString(),
      payment_ids: unsettled.map((payment) => cleanText(payment.id)),
      created_at: nowIso()
    };
    for (const payment of unsettled) {
      payment.payout_id = id;
      payment.status = "settled";
    }
    state.payouts[id] = record;
    return record;
  });
  const eventBase = {
    id: cleanText(payout.id),
    amount: cents(payout.amount),
    fee: cents(payout.fee),
    currency: cleanText(payout.currency),
    expected_arrival_date: cleanText(payout.expected_arrival_date),
    payment_ids: asArray(payout.payment_ids).map(cleanText)
  };
  await emitMockEvent(orgId, "v2.payout.created", { ...eventBase, status: "created" });
  const arrivedAt = nowIso();
  await withMockState(orgId, (state) => {
    const record = state.payouts[cleanText(payout.id)];
    if (record) {
      record.status = "completed";
      record.arrived_at = arrivedAt;
    }
  });
  await emitMockEvent(orgId, "v2.payout.completed", { ...eventBase, status: "completed", arrived_at: arrivedAt });
  return { payout: { ...payout, status: "completed", arrived_at: arrivedAt } };
}

/**
 * Synthesizes a captured provider payment carrying NO reference back to any
 * of our transactions (no reference_id, no user_fields), so the payment-event
 * projection creates an unmatched shadow record — the drivable feed for the
 * unmatched-settlements reconciliation queue.
 */
async function createOrphanMockPayment(orgId: string, input: JsonObject) {
  const payment = await withMockState(orgId, async (state) => {
    const amount = input.amount_cents !== undefined ? Math.max(1, cents(input.amount_cents)) : 12_345;
    const planId = await resolveMockPlanId(orgId, state);
    const fee = mockCardFeeCents(planId, amount);
    const intentId = mockId("pi");
    state.payment_intents[intentId] = {
      id: intentId,
      status: "captured",
      amount,
      currency: "USD",
      reference_id: "",
      user_fields: {},
      auto_capture: true,
      amount_captured: amount,
      amount_refunded: 0,
      created_at: nowIso()
    };
    const id = mockId("pay");
    const record: JsonObject = {
      id,
      payment_intent_id: intentId,
      payment_method_id: "pm_mock_orphan",
      status: "captured",
      amount,
      currency: "USD",
      fee,
      merchant_amount: Math.max(0, amount - fee),
      processing_plan_id: planId,
      auth_code: `A${randomBytes(3).toString("hex").toUpperCase()}`,
      decline_category: "",
      reference_id: "",
      user_fields: {},
      amount_refunded: 0,
      payout_id: "",
      created_at: nowIso()
    };
    state.payments[id] = record;
    return record;
  });
  const eventBase = {
    id: cleanText(payment.id),
    payment_intent_id: cleanText(payment.payment_intent_id),
    amount: cents(payment.amount),
    currency: cleanText(payment.currency),
    fee: cents(payment.fee),
    merchant_amount: cents(payment.merchant_amount)
  };
  await emitMockEvent(orgId, "v2.payment.created", { ...eventBase, status: "captured" });
  await emitMockEvent(orgId, "v2.payment.captured", { ...eventBase, status: "captured" });
  return { payment: mapMockPayment(payment) };
}

// Card-network reason codes the simulator gives each reason (Visa's where
// one exists), so the dev disputes page shows what Forward would send.
const MOCK_DISPUTE_REASONS: Record<string, { code: number; text: string }> = {
  fraudulent: { code: 10.4, text: "Other Fraud - Card Absent Environment" },
  product_not_received: { code: 13.1, text: "Merchandise/Services Not Received" },
  not_as_described: { code: 13.3, text: "Not as Described or Defective Merchandise/Services" },
  duplicate: { code: 12.6, text: "Duplicate Processing or Paid by Other Means" },
  credit_not_processed: { code: 13.6, text: "Credit Not Processed" },
  cancelled: { code: 13.7, text: "Cancelled Merchandise/Services" },
  incorrect_amount: { code: 12.5, text: "Incorrect Amount" }
};

async function openMockDispute(orgId: string, input: JsonObject) {
  const dispute = await withMockState(orgId, (state) => {
    const requested = cleanText(input.payment_id);
    const payment = state.payments[requested]
      || Object.values(state.payments).find((entry) => cleanText(asObject(entry.user_fields).payment_id) === requested
        || cleanText(entry.reference_id) === requested);
    if (!payment) throw notFound("mock_payment_not_found", "Mock payment was not found for the dispute.");
    const id = mockId("dp");
    const reason = cleanText(input.reason) || "fraudulent";
    const today = nowIso().slice(0, 10);
    const respondBy = addBusinessDays(new Date(), 10).toISOString();
    const card = asObject(asObject(payment.payment_method).card);
    // Shaped like Forward's DisputeDTO (GP-76), plus the older field names
    // the projection also reads.
    const record: JsonObject = {
      id,
      entity: "dispute",
      payment_id: cleanText(payment.id),
      payment_intent_id: cleanText(payment.payment_intent_id),
      status: "created",
      amount: input.amount_cents !== undefined ? Math.max(0, cents(input.amount_cents)) : cents(payment.amount),
      currency: cleanText(payment.currency),
      reason,
      reason_disputed: MOCK_DISPUTE_REASONS[reason]?.text || reason.replace(/_/g, " "),
      reason_disputed_code: MOCK_DISPUTE_REASONS[reason]?.code ?? 0,
      respond_by: respondBy,
      response_due_date: respondBy.slice(0, 10),
      original_response_due_date: respondBy.slice(0, 10),
      dispute_date: today,
      dispute_received_date: today,
      reference_meta: {
        card_last_four: cleanText(card.last_four_digits || card.last4) || "4242",
        authorization_code: cleanText(payment.authorization_code) || "MOCK01",
        transaction_date: cleanText(payment.created_at).slice(0, 10),
        transaction_amount: cents(payment.amount)
      },
      notes: [],
      attachments: [],
      reference_id: cleanText(payment.reference_id),
      user_fields: asObject(payment.user_fields),
      created_at: nowIso()
    };
    state.disputes[id] = record;
    return record;
  });
  await emitMockEvent(orgId, "v2.dispute.created", { ...dispute });
  return { dispute: mapMockDispute(dispute) };
}

// --- Dated history (development data only) ------------------------------------

/**
 * A charge the simulator made in the past, for an organization's history on
 * development data (the demo company's 18 months). Each one is a real simulator
 * charge: an intent and a captured payment in the simulator's state, with the
 * plan's fees, so it can be refunded, settled into a payout and disputed like
 * any other simulator payment. Nothing calls this on production data
 * (`mockProviderAllowed()` is checked by the caller and again here).
 */
export type SimulatorHistoryChargeInput = {
  /** Our payment id: the intent's reference id, as a live checkout would set it. */
  payment_id: string;
  amount_cents: number;
  rail: "card" | "bank";
  /** When the customer paid. */
  at: string;
  brand?: string;
  last4?: string;
  holder_name?: string;
  zip?: string;
  initiated_by?: "customer" | "merchant";
  invoice_id?: string;
  project_id?: string;
  organization_id?: string;
};

export type SimulatorHistoryCharge = {
  payment_id: string;
  provider_payment_id: string;
  provider_intent_id: string;
  payment_method_id: string;
  amount_cents: number;
  fee_cents: number;
  merchant_amount_cents: number;
  rail: "card" | "bank";
  brand: string;
  last4: string;
  auth_code: string;
  at: string;
};

function bankFeeCents(planId: string, amountCents: number) {
  const plan = MOCK_PROCESSING_PLANS.find((entry) => cleanText(entry.id) === cleanText(planId)) || asObject(MOCK_PROCESSING_PLANS[0]);
  const bank = asObject(asObject(plan.fees).bank);
  const variable = Math.round(Math.max(0, amountCents) * cents(bank.rate_bps) / 10_000);
  return cents(bank.cap_cents) ? Math.min(cents(bank.cap_cents), variable) : variable;
}

function requireDevelopmentSimulator() {
  if (env.dataEnvironment === "production") {
    throw badRequest("simulator_unavailable", "The payment simulator never runs on production data.");
  }
}

/** Charges many dated payments in one write of the simulator's state (idempotent per payment id). */
export async function chargeSimulatorHistory(orgId: string, charges: SimulatorHistoryChargeInput[]): Promise<SimulatorHistoryCharge[]> {
  requireDevelopmentSimulator();
  return withMockState(orgId, async (state) => {
    const planId = await resolveMockPlanId(orgId, state);
    const results: SimulatorHistoryCharge[] = [];
    for (const input of charges) {
      const paymentId = cleanText(input.payment_id);
      const amount = cents(input.amount_cents);
      const at = new Date(cleanText(input.at));
      if (!paymentId || amount <= 0 || !Number.isFinite(at.getTime())) {
        throw badRequest("simulator_history_invalid", "A history charge needs a payment id, an amount and a date.");
      }
      const key = `fm-history-${paymentId}`;
      const remembered = rememberedId(state, key, "payment");
      const existing = remembered ? state.payments[remembered] : null;
      if (existing) {
        const method = asObject(state.payment_methods[cleanText(existing.payment_method_id)]);
        results.push({
          payment_id: paymentId,
          provider_payment_id: cleanText(existing.id),
          provider_intent_id: cleanText(existing.payment_intent_id),
          payment_method_id: cleanText(existing.payment_method_id),
          amount_cents: cents(existing.amount),
          fee_cents: cents(existing.fee),
          merchant_amount_cents: cents(existing.merchant_amount),
          rail: cleanText(existing.payment_rail_type) === "bank" ? "bank" : "card",
          brand: cleanText(method.brand),
          last4: cleanText(method.last4),
          auth_code: cleanText(existing.auth_code),
          at: cleanText(existing.created_at)
        });
        continue;
      }
      const iso = at.toISOString();
      const rail = input.rail === "bank" ? "bank" : "card";
      const brand = rail === "bank" ? "Bank" : (cleanText(input.brand) || "Visa");
      const last4 = (cleanText(input.last4).replace(/\D/g, "").slice(-4)) || (rail === "bank" ? "6789" : "4242");
      const fee = rail === "bank" ? bankFeeCents(planId, amount) : mockCardFeeCents(planId, amount);
      const userFields = {
        payment_id: paymentId,
        ...(cleanText(input.organization_id) ? { organization_id: cleanText(input.organization_id) } : {}),
        ...(cleanText(input.project_id) ? { project_id: cleanText(input.project_id) } : {})
      };
      const merchantInitiated = input.initiated_by === "merchant";
      const orderDetails = {
        card_not_present_type: "ecommerce",
        initiated_by: merchantInitiated ? "merchant" : "customer",
        ...(cleanText(input.invoice_id) ? { invoice_id: cleanText(input.invoice_id) } : {}),
        ...(cleanText(input.zip) ? { ship_to_zip: cleanText(input.zip) } : {})
      };
      const methodId = forwardStyleId("pm", at);
      state.payment_methods[methodId] = {
        id: methodId,
        type: rail,
        brand,
        last4,
        exp_month: rail === "card" ? 1 + (amount % 12) : 0,
        exp_year: rail === "card" ? at.getUTCFullYear() + 3 : 0,
        ...(rail === "bank" ? { account_type: "checking" } : {}),
        holder_name: cleanText(input.holder_name),
        billing_details: cleanText(input.zip) ? { address: { postal_code: cleanText(input.zip) } } : {},
        user_fields: userFields,
        created_at: iso
      };
      const intentId = forwardStyleId("pi", at);
      state.payment_intents[intentId] = {
        id: intentId,
        history: true,
        status: "captured",
        amount,
        currency: "USD",
        reference_id: paymentId,
        user_fields: userFields,
        order_details: orderDetails,
        payment_method_types: [rail],
        auto_capture: true,
        description: "",
        client_secret: `${intentId}_secret_${randomBytes(8).toString("hex")}`,
        amount_captured: amount,
        amount_refunded: 0,
        amount_voided: 0,
        created_at: iso
      };
      const providerPaymentId = forwardStyleId("pmt", at);
      const authCode = rail === "card" ? `A${randomBytes(3).toString("hex").toUpperCase()}` : "";
      state.payments[providerPaymentId] = {
        id: providerPaymentId,
        payment_intent_id: intentId,
        payment_method_id: methodId,
        payment_method: rail === "card" ? { card: { brand, last_four_digits: last4 } } : { bank: { last_four_digits: last4 } },
        payment_rail_type: rail,
        status: "captured",
        amount,
        currency: "USD",
        fee,
        merchant_amount: Math.max(0, amount - fee),
        processing_plan_id: planId,
        auth_code: authCode,
        authorization_code: authCode,
        decline_category: "",
        decline_category_text: "",
        reference_id: paymentId,
        user_fields: userFields,
        order_details: orderDetails,
        billing_details: cleanText(input.zip) ? { address: { postal_code: cleanText(input.zip) } } : {},
        amount_refunded: 0,
        amount_voided: 0,
        payout_id: "",
        history: true,
        created_at: iso
      };
      remember(state, key, "payment", providerPaymentId);
      results.push({
        payment_id: paymentId,
        provider_payment_id: providerPaymentId,
        provider_intent_id: intentId,
        payment_method_id: methodId,
        amount_cents: amount,
        fee_cents: fee,
        merchant_amount_cents: Math.max(0, amount - fee),
        rail,
        brand,
        last4,
        auth_code: authCode,
        at: iso
      });
    }
    return results;
  });
}

/** Business days a captured payment waits before it is paid out (Forward pays card and bank in about two). */
const SETTLEMENT_BUSINESS_DAYS = 2;

/**
 * Pays out every captured simulator payment whose payout date (two business
 * days after the charge) is on or before `through`: one payout per payout
 * day, net of fees and refunds, created on that day and arriving one business
 * day later. Each payout goes through the same `v2.payout.created` and
 * `v2.payout.completed` events Forward's webhooks deliver, so the payout
 * records, their payments and the cleared dates are written by the one
 * projection. Payments whose payout day is later stay captured.
 */
export async function settleSimulatorHistory(orgId: string, input: { through: string }) {
  requireDevelopmentSimulator();
  const through = new Date(cleanText(input.through));
  if (!Number.isFinite(through.getTime())) throw badRequest("simulator_history_invalid", "Settling needs a date.");
  const payouts = await withMockState(orgId, (state) => {
    const byDay = new Map<string, JsonObject[]>();
    for (const payment of Object.values(state.payments)) {
      if (cleanText(payment.status) !== "captured" || cleanText(payment.payout_id)) continue;
      const created = new Date(cleanText(payment.created_at));
      if (!Number.isFinite(created.getTime())) continue;
      const payoutDay = addBusinessDays(created, SETTLEMENT_BUSINESS_DAYS);
      payoutDay.setUTCHours(14, 0, 0, 0);
      if (payoutDay.getTime() > through.getTime()) continue;
      const key = payoutDay.toISOString();
      byDay.set(key, [...(byDay.get(key) || []), payment]);
    }
    const created: JsonObject[] = [];
    for (const [day, members] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const id = forwardStyleId("po", new Date(day));
      const arrival = addBusinessDays(new Date(day), 1);
      const record: JsonObject = {
        id,
        status: "completed",
        amount: members.reduce((sum, payment) => sum + Math.max(0, cents(payment.merchant_amount) - cents(payment.amount_refunded)), 0),
        fee: members.reduce((sum, payment) => sum + Math.max(0, cents(payment.fee)), 0),
        currency: "USD",
        expected_arrival_date: arrival.toISOString(),
        arrived_at: arrival.toISOString(),
        payment_ids: members.map((payment) => cleanText(payment.id)),
        created_at: day
      };
      for (const payment of members) {
        payment.payout_id = id;
        payment.status = "settled";
      }
      state.payouts[id] = record;
      created.push(record);
    }
    return created;
  });
  for (const payout of payouts) {
    const eventBase = {
      id: cleanText(payout.id),
      amount: cents(payout.amount),
      fee: cents(payout.fee),
      currency: "USD",
      expected_arrival_date: cleanText(payout.expected_arrival_date),
      payment_ids: asArray(payout.payment_ids).map(cleanText),
      created_at: cleanText(payout.created_at)
    };
    await emitMockEvent(orgId, "v2.payout.created", { ...eventBase, status: "created" });
    await emitMockEvent(orgId, "v2.payout.completed", { ...eventBase, status: "completed", arrived_at: cleanText(payout.arrived_at) });
  }
  return { payouts: payouts.map((payout) => ({ id: cleanText(payout.id), amount_cents: cents(payout.amount), fee_cents: cents(payout.fee), created_at: cleanText(payout.created_at), payments: asArray(payout.payment_ids).length })) };
}

/**
 * A dispute the simulator opened in the past, already decided: the card
 * network's answer (`won` or `lost`) came back before today. Goes through the
 * same `v2.dispute.*` events as a live one.
 */
export async function disputeSimulatorHistory(orgId: string, input: { provider_payment_id: string; at: string; outcome: "won" | "lost" | "open"; reason?: string }) {
  requireDevelopmentSimulator();
  const at = new Date(cleanText(input.at));
  if (!Number.isFinite(at.getTime())) throw badRequest("simulator_history_invalid", "A dispute needs a date.");
  const dispute = await withMockState(orgId, (state) => {
    const payment = state.payments[cleanText(input.provider_payment_id)];
    if (!payment) throw notFound("mock_payment_not_found", "Simulator payment was not found for the dispute.");
    const reason = MOCK_DISPUTE_REASONS[cleanText(input.reason)] ? cleanText(input.reason) : "product_not_received";
    const respondBy = addBusinessDays(at, 10).toISOString();
    const closedAt = input.outcome === "open" ? "" : addBusinessDays(at, 30).toISOString();
    const authCode = cleanText(payment.auth_code);
    const record: JsonObject = {
      id: forwardStyleId("dp", at),
      entity: "dispute",
      payment_id: cleanText(payment.id),
      payment_intent_id: cleanText(payment.payment_intent_id),
      status: input.outcome === "open" ? "created" : input.outcome,
      amount: cents(payment.amount),
      currency: cleanText(payment.currency || "USD"),
      reason,
      reason_disputed: MOCK_DISPUTE_REASONS[reason]!.text,
      reason_disputed_code: MOCK_DISPUTE_REASONS[reason]!.code,
      respond_by: respondBy,
      response_due_date: respondBy.slice(0, 10),
      original_response_due_date: respondBy.slice(0, 10),
      dispute_date: at.toISOString().slice(0, 10),
      dispute_received_date: at.toISOString().slice(0, 10),
      ...(closedAt ? { closed_date: closedAt.slice(0, 10) } : {}),
      reference_meta: {
        card_last_four: cleanText(asObject(asObject(payment.payment_method).card).last_four_digits) || "4242",
        authorization_code: authCode,
        transaction_date: cleanText(payment.created_at).slice(0, 10),
        transaction_amount: cents(payment.amount)
      },
      notes: [],
      attachments: [],
      reference_id: cleanText(payment.reference_id),
      user_fields: asObject(payment.user_fields),
      created_at: at.toISOString()
    };
    state.disputes[cleanText(record.id)] = record;
    return record;
  });
  await emitMockEvent(orgId, "v2.dispute.created", { ...dispute, status: "created" });
  if (input.outcome !== "open") await emitMockEvent(orgId, `v2.dispute.${input.outcome}`, { ...dispute });
  return { dispute: mapMockDispute(dispute) };
}
