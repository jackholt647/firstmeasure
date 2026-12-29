import { registerAction } from "../platform/publication/actions.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { forbidden } from "../platform/errors.js";
import { hasPermission } from "../platform/auth.js";
import { isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { getMerchantConfigForOps } from "./merchant_config.js";
import { payoutBankNeedsCompany } from "./payout_bank.js";
import { paymentsReadiness, type PaymentsReadiness } from "./readiness.js";

/**
 * Starting Money's payment setup (docs/architecture/payments.md, GP-128): it turns on online processing
 * (`money.merchant_processing`) as the person, so Forward's application can open. Only someone who manages company
 * settings may, in an organization that has Money; the processor, the merchant account and its approval still come only
 * from Forward and Boarding Ops. The browser cannot do this with the capabilities route: that is operator only, and in
 * an ordinary organization it was refused, so the setup opened on "Merchant boarding is not available".
 */
const SWITCHES = { "money.take_payment": true, "money.merchant_processing": true } as const;

export async function startPaymentsSetup(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !hasPermission(ctx.auth, "manage_company_settings")) {
    throw forbidden("payments_setup_denied", "Company settings access is required to set up payments.");
  }
  const off = [];
  for (const key of Object.keys(SWITCHES)) if (!(await isCapabilityEnabled(ctx.organizationId, key))) off.push(key);
  if (off.length) await saveCapabilityValues(ctx.organizationId, Object.fromEntries(off.map((key) => [key, true])));
  return { started: true, readiness: await paymentsReadiness(ctx.organizationId) };
}

export function registerPaymentsSetupPublication() {
  registerAction({
    id: "payments.setup.start", version: "1", domain: "payments", implementation: backendImplementationDigest(),
    description: "Start the organization's payment setup: turn on taking payments online, so Forward's merchant application can open. Answers where payments stand (readiness).",
    inputSchema: { type: "object", additionalProperties: false }, outputSchema: { type: "object" },
    executionKinds: ["api", "agent"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["platform.money"] },
    effect: "write", idempotency: "required",
    execute: (ctx) => startPaymentsSetup(ctx)
  });
}

/**
 * Where an organization's payment setup stands, in the words an agent uses with the person (GP-393: the proposal flow asks
 * about payments before sending): `unavailable` (Money is off, or the processor is not reachable: say nothing of it),
 * `not_started`, `started` (an application not yet submitted, or Forward needs more information), `waiting` (submitted
 * and under review, or approved with processing not on yet), `ready` (customers can pay online: requirePaymentsReady
 * passes) or `declined`. Read from the same state as readiness; nothing is written. `bank` is set when the company can
 * be paid by customers but cannot be paid out until it does something about its bank account: `missing`, `information`
 * (Forward asks for more) or `failed`.
 */
export type PaymentsBankGap = "" | "missing" | "information" | "failed";
export type PaymentsSetupState = "unavailable" | "not_started" | "started" | "waiting" | "ready" | "declined";
const SUBMITTED = ["SUBMITTED", "UNDER_REVIEW", "UNDERWRITING", "CREDIT_PENDED", "CONDITIONALLY_APPROVED", "APPROVED"];
export async function paymentsSetupState(orgId: string): Promise<{ state: PaymentsSetupState; readiness: PaymentsReadiness; bank: PaymentsBankGap }> {
  const readiness = await paymentsReadiness(orgId);
  if (readiness.ready) {
    const config = await getMerchantConfigForOps(orgId), state = config?.forward.payout_bank.state;
    return { state: "ready", readiness, bank: !payoutBankNeedsCompany(config) ? "" : state === "none" ? "missing" : state as PaymentsBankGap };
  }
  const bank = "";
  if (readiness.reason === "money_off" || readiness.reason === "provider_unavailable") return { state: "unavailable", readiness, bank };
  if (readiness.reason === "take_payment_off" || readiness.reason === "online_processing_off") return { state: "not_started", readiness, bank };
  const forward = (await getMerchantConfigForOps(orgId))?.forward;
  const status = String(forward?.boarding_status || "").trim().toUpperCase();
  if (status === "DECLINED" || status === "CANCELLED") return { state: "declined", readiness, bank };
  if (SUBMITTED.includes(status) || readiness.reason === "processing_disabled") return { state: "waiting", readiness, bank };
  return { state: forward?.application_id || forward?.account_id || status ? "started" : "not_started", readiness, bank };
}
