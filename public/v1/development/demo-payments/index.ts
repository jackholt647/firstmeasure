import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { refundPaymentWithProvider } from "../../payments/provider_refunds.js";
import {
  chargeSimulatorHistory,
  disputeSimulatorHistory,
  MOCK_PROVIDER,
  settleSimulatorHistory,
  type SimulatorHistoryCharge,
  type SimulatorHistoryChargeInput
} from "../../payments/providers/mock.js";
import { mockProviderAllowed, type PaymentsReadiness } from "../../payments/readiness.js";
import { connectSharedSandboxAccount } from "../../payments/shared_sandbox.js";
import type { MerchantDisplay } from "../../payments/merchant_config.js";
import { createPayment, readPayment } from "../../payments/storage.js";

/**
 * Payments for a demo organization (development only; payments-notes.md in
 * the demo-company notes). Two halves, neither pretending:
 *
 * - `ensureReady()` connects the organization to the shared Forward sandbox
 *   merchant account, so `requirePaymentsReady` passes and a payment taken in
 *   the demo goes through Forward's own card and bank elements to Forward's
 *   sandbox. Forward's merchant portal (Settings › Money › Accounts, Manage) is
 *   left out, since it would show the shared account rather than this
 *   company (`hideMerchantPortal`, the demo configuration's choice).
 * - The 18 months before launch are charges made by the in-process payment
 *   simulator, dated in the past: each payment is a captured simulator charge
 *   with its fees, recorded through the ordinary payment writer with the
 *   simulator's ids, refundable through the simulator, settled into payouts
 *   and disputable through the same events Forward's webhooks deliver. The
 *   simulator refuses on production data.
 *
 * Cash and check payments need no processor: `recordOffline` records them the
 * way staff do from the record-payment form.
 */

export type DemoPaymentsContext = PlatformAuthContext;

export type DemoChargeInput = {
  /** Our payment id; give a stable one to make a launch repeatable. */
  id?: string;
  projectId: string;
  /** The receivable this pays (a deposit, progress or final payment); without one it applies to the next one due. */
  obligationId?: string;
  amountCents: number;
  rail?: "card" | "bank";
  /** When the customer paid (ISO). */
  at: string;
  payer?: { name?: string; email?: string; zip?: string; contactId?: string };
  /** Card brand and last four; chosen from the payment id when left out. */
  card?: { brand?: string; last4?: string };
  /** `customer` paid in the portal or from a document; `merchant` is staff Take a payment or autopay. */
  initiatedBy?: "customer" | "merchant";
  invoiceId?: string;
  documentId?: string;
  note?: string;
};

export type DemoCharge = { paymentId: string; providerPaymentId: string; providerIntentId: string; feeCents: number; merchantAmountCents: number; rail: "card" | "bank"; brand: string; last4: string };

export type DemoRefundInput = { paymentId: string; amountCents?: number; at: string; reason?: string };

export type DemoOfflineInput = {
  id?: string;
  projectId: string;
  obligationId?: string;
  amountCents: number;
  method: "cash" | "check";
  checkNumber?: string;
  at: string;
  payer?: { name?: string; contactId?: string };
  note?: string;
};

const CARDS = [
  { brand: "Visa", last4s: ["4242", "1881", "0077", "5556", "3119", "9024"] },
  { brand: "Mastercard", last4s: ["4444", "5100", "2719", "8210"] },
  { brand: "Amex", last4s: ["8431", "1005"] },
  { brand: "Discover", last4s: ["1117", "9424"] }
];
// Rough US share of card payments by network.
const CARD_WEIGHTS = [0.55, 0.27, 0.11, 0.07];

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function hash(text: string) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0) / 4294967296;
}

function stableId(prefix: string, ...parts: unknown[]) {
  const key = parts.map(cleanText).join("|");
  return `${prefix}_demo_${Math.floor(hash(key) * 1e12).toString(36)}${Math.floor(hash(`${key}#`) * 1e12).toString(36)}`;
}

function cardFor(seed: string) {
  let roll = hash(seed);
  let index = 0;
  while (index < CARD_WEIGHTS.length - 1 && roll >= CARD_WEIGHTS[index]!) {
    roll -= CARD_WEIGHTS[index]!;
    index += 1;
  }
  const card = CARDS[index]!;
  return { brand: card.brand, last4: card.last4s[Math.floor(hash(`${seed}:last4`) * card.last4s.length)] };
}

function isoAt(value: string, label: string) {
  const time = Date.parse(cleanText(value));
  if (!Number.isFinite(time)) throw badRequest("demo_payment_date_invalid", `${label} needs a valid date.`);
  return new Date(time).toISOString();
}

function methodDescriptor(charge: SimulatorHistoryCharge) {
  return charge.rail === "bank"
    ? { type: "ach", label: `Bank ending in ${charge.last4}`, brand: "", last4: charge.last4 }
    : { type: "card", label: `${charge.brand} ending in ${charge.last4}`, brand: charge.brand, last4: charge.last4 };
}

export async function demoPayments(ctx: DemoPaymentsContext, options: { hideMerchantPortal?: boolean; display?: Partial<MerchantDisplay> } = {}) {
  const orgId = cleanText(ctx.orgId);
  if (!orgId) throw badRequest("demo_payments_org_missing", "Demo payments need an organization.");
  if (!mockProviderAllowed()) throw badRequest("demo_payments_unavailable", "Demo payment history is for development data only.");
  const hideMerchantPortal = options.hideMerchantPortal !== false;

  async function record(input: DemoChargeInput, charge: SimulatorHistoryCharge): Promise<DemoCharge> {
    const result: DemoCharge = {
      paymentId: charge.payment_id,
      providerPaymentId: charge.provider_payment_id,
      providerIntentId: charge.provider_intent_id,
      feeCents: charge.fee_cents,
      merchantAmountCents: charge.merchant_amount_cents,
      rail: charge.rail,
      brand: charge.brand,
      last4: charge.last4
    };
    if (await readPayment(orgId, charge.payment_id).catch(() => null)) return result;
    const payer = input.payer || {};
    await createPayment(orgId, {
      id: charge.payment_id,
      direction: "inbound",
      status: "settled",
      amount_cents: charge.amount_cents,
      project_id: input.projectId,
      ...(cleanText(input.obligationId) ? { obligation_id: cleanText(input.obligationId) } : {}),
      contact_ref: cleanText(payer.contactId) ? { id: cleanText(payer.contactId), name: cleanText(payer.name) } : {},
      method: methodDescriptor(charge),
      provider: MOCK_PROVIDER,
      fee_cents: charge.fee_cents,
      merchant_amount_cents: charge.merchant_amount_cents,
      processor: {
        provider: MOCK_PROVIDER,
        provider_payment_id: charge.provider_payment_id,
        provider_intent_id: charge.provider_intent_id,
        rail: charge.rail,
        ...(charge.auth_code ? { auth_code: charge.auth_code } : {})
      },
      received_at: charge.at,
      settled_at: charge.at,
      notes: cleanText(input.note),
      metadata: {
        source: "demo_history",
        initiated_by: input.initiatedBy === "merchant" ? "merchant" : "customer",
        ...(cleanText(input.invoiceId) ? { invoice_id: cleanText(input.invoiceId) } : {}),
        ...(cleanText(input.documentId) ? { document_id: cleanText(input.documentId) } : {})
      }
    }, ctx);
    return result;
  }

  function simulatorInput(input: DemoChargeInput): SimulatorHistoryChargeInput {
    const at = isoAt(input.at, "A payment");
    if (!cleanText(input.projectId)) throw badRequest("demo_payment_project_missing", "A demo payment needs its project.");
    const amount = Math.round(Number(input.amountCents));
    if (!(amount > 0)) throw badRequest("demo_payment_amount_invalid", "A demo payment needs an amount.");
    const paymentId = cleanText(input.id) || stableId("payment", orgId, input.projectId, input.obligationId, amount, at);
    const rail = input.rail === "bank" ? "bank" : "card";
    const card = cardFor(`${orgId}:${cleanText(input.payer?.contactId) || cleanText(input.payer?.name) || input.projectId}`);
    return {
      payment_id: paymentId,
      amount_cents: amount,
      rail,
      at,
      brand: cleanText(input.card?.brand) || card.brand,
      last4: cleanText(input.card?.last4) || (rail === "bank" ? String(1000 + Math.floor(hash(`${paymentId}:bank`) * 9000)) : card.last4),
      holder_name: cleanText(input.payer?.name),
      zip: cleanText(input.payer?.zip),
      initiated_by: input.initiatedBy === "merchant" ? "merchant" : "customer",
      invoice_id: cleanText(input.invoiceId),
      project_id: cleanText(input.projectId),
      organization_id: orgId
    };
  }

  const api = {
    /** Connects the organization to the shared Forward sandbox account; afterwards `requirePaymentsReady` passes. */
    async ensureReady(): Promise<PaymentsReadiness> {
      // Settings › Money shows a finished merchant: a masked account number of its
      // own, its payout bank and the plan (never the shared account's id).
      const digits = (salt: string) => String(1000 + Math.floor(hash(`${orgId}:${salt}`) * 9000));
      const readiness = await connectSharedSandboxAccount(orgId, {
        hideMerchantPortal,
        display: {
          account_label: `••••${digits("account")}`,
          plan_name: "Flat rate",
          gateway_label: "Boarded",
          bank_account_type: "checking",
          bank_last4: digits("bank"),
          ...options.display
        }
      });
      return readiness;
    },

    /** One customer payment made in the past, charged on the simulator and recorded like a live one. */
    async charge(input: DemoChargeInput): Promise<DemoCharge> {
      const [result] = await api.chargeMany([input]);
      return result!;
    },

    /** Many payments with one write of the simulator's state; recorded in the order given. */
    async chargeMany(inputs: DemoChargeInput[]): Promise<DemoCharge[]> {
      const prepared = inputs.map(simulatorInput);
      const charges = await chargeSimulatorHistory(orgId, prepared);
      const results: DemoCharge[] = [];
      for (let index = 0; index < inputs.length; index += 1) results.push(await record(inputs[index]!, charges[index]!));
      return results;
    },

    /**
     * Refunds part or all of a simulator payment at the simulator (after paying
     * out everything due by then, as a refund of a settled payment would be).
     */
    async refund(input: DemoRefundInput) {
      const at = isoAt(input.at, "A refund");
      await settleSimulatorHistory(orgId, { through: at });
      const payment = await readPayment(orgId, cleanText(input.paymentId));
      if (cleanText((payment as JsonObject).provider) !== MOCK_PROVIDER) {
        throw badRequest("demo_refund_not_simulator", "Only simulator history payments are refunded here; refund live sandbox payments from Money.");
      }
      return refundPaymentWithProvider(orgId, cleanText(input.paymentId), {
        ...(input.amountCents !== undefined ? { amount_cents: Math.round(Number(input.amountCents)) } : {}),
        reason: cleanText(input.reason) || "requested_by_customer",
        received_at: at,
        settled_at: at
      }, ctx);
    },

    /** Pays out every simulator payment due by `through` (default now): one payout per day, arriving a business day later. */
    async settleThrough(through: string = new Date().toISOString()) {
      return settleSimulatorHistory(orgId, { through: isoAt(through, "Settling") });
    },

    /** A card dispute opened at `at` on a simulator payment; `won`/`lost` are already decided, `open` awaits a response. */
    async dispute(input: { paymentId: string; at: string; outcome?: "won" | "lost" | "open"; reason?: string }) {
      const payment = await readPayment(orgId, cleanText(input.paymentId)) as JsonObject;
      const providerPaymentId = cleanText((payment.processor as JsonObject | undefined)?.provider_payment_id);
      if (cleanText(payment.provider) !== MOCK_PROVIDER || !providerPaymentId) {
        throw badRequest("demo_dispute_not_simulator", "Only simulator history payments can be disputed here.");
      }
      return disputeSimulatorHistory(orgId, {
        provider_payment_id: providerPaymentId,
        at: isoAt(input.at, "A dispute"),
        outcome: input.outcome || "won",
        reason: input.reason
      });
    },

    /** A cash or check payment staff recorded; no processor is involved. */
    async recordOffline(input: DemoOfflineInput) {
      const at = isoAt(input.at, "A payment");
      const amount = Math.round(Number(input.amountCents));
      const id = cleanText(input.id) || stableId("payment", orgId, input.projectId, input.obligationId, amount, at, input.method);
      if (await readPayment(orgId, id).catch(() => null)) return { paymentId: id };
      const check = input.method === "check";
      await createPayment(orgId, {
        id,
        direction: "inbound",
        status: "settled",
        amount_cents: amount,
        project_id: input.projectId,
        ...(cleanText(input.obligationId) ? { obligation_id: cleanText(input.obligationId) } : {}),
        contact_ref: cleanText(input.payer?.contactId) ? { id: cleanText(input.payer?.contactId), name: cleanText(input.payer?.name) } : {},
        method: {
          type: input.method,
          label: check ? (cleanText(input.checkNumber) ? `Check #${cleanText(input.checkNumber)}` : "Check") : "Cash",
          ...(check && cleanText(input.checkNumber) ? { check_number: cleanText(input.checkNumber) } : {})
        },
        received_at: at,
        settled_at: at,
        notes: cleanText(input.note),
        metadata: { source: "demo_history" }
      }, ctx);
      return { paymentId: id };
    }
  };
  return api;
}

export type DemoPayments = Awaited<ReturnType<typeof demoPayments>>;
