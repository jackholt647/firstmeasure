import { saveCapabilityValues } from "../platform/capabilities.js";
import { badRequest } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { getMerchantConfigForOps, upsertMerchantConfig } from "./merchant_config.js";
import { createForwardBoardingAdapter, FORWARD_PROVIDER, forwardEnvironment } from "./providers/forward.js";
import { paymentsReadiness, type PaymentsReadiness } from "./readiness.js";

/**
 * A shared sandbox account (payments.md): on development data an organization
 * can charge through one Forward sandbox merchant account that another
 * organization boarded, instead of boarding its own. Forward cannot create an
 * approved account by API (a person finishes the hosted application), so the
 * demo organizations a launch creates all take payments through
 * `env.forwardSharedSandboxAccountId`.
 *
 * Nothing here pretends: the account is read from Forward, and readiness is
 * the ordinary answer (`requirePaymentsReady` charges that real sandbox
 * account). The organization is marked `shared_account`, so account and
 * application events stay with the owner and payment events reach the sharer
 * that made the charge. Refused on production data and against Forward's
 * production API.
 */

export type ConnectSharedSandboxOptions = {
  /** Leave Forward's merchant portal (Settings › Money › Accounts, Manage) out: it shows the shared account, not this organization. */
  hideMerchantPortal?: boolean;
};

const SWITCHES = { "money.take_payment": true, "money.merchant_processing": true };

export function sharedSandboxAccountId() {
  return String(env.forwardSharedSandboxAccountId || "").trim();
}

export async function connectSharedSandboxAccount(orgId: string, options: ConnectSharedSandboxOptions = {}): Promise<PaymentsReadiness> {
  if (env.dataEnvironment === "production" || forwardEnvironment() === "production") {
    throw badRequest("shared_sandbox_unavailable", "A shared sandbox account is only for development data on Forward's sandbox.");
  }
  const accountId = sharedSandboxAccountId();
  if (!accountId) throw badRequest("shared_sandbox_unconfigured", "FORWARD_SHARED_SANDBOX_ACCOUNT_ID is not set.");
  const existing = await getMerchantConfigForOps(orgId);
  const own = existing && !existing.forward.shared_account
    && (existing.forward.application_id || existing.forward.business_id || (existing.forward.account_id && existing.forward.account_id !== accountId));
  if (own) {
    throw badRequest("merchant_account_exists", "This organization has its own merchant application or account; it is not connected to the shared sandbox account.");
  }
  if (existing && !existing.forward.shared_account && existing.forward.account_id === accountId) {
    throw badRequest("merchant_account_exists", "This organization owns the shared sandbox account.");
  }

  // What Forward says about the account, when Forward is reachable here.
  let processing = true;
  let payouts = true;
  let status = "ACTIVE";
  let gatewayMid = "";
  if (forwardEnvironment() === "sandbox") {
    const account = await createForwardBoardingAdapter({ accountId }).getAccount(accountId);
    processing = account.processing_enabled;
    payouts = account.payouts_enabled;
    status = account.status;
    gatewayMid = account.gateway_mid;
    if (!processing) throw badRequest("shared_sandbox_not_processing", "Forward has processing off for the shared sandbox account.");
  }
  await saveCapabilityValues(orgId, SWITCHES);
  const now = new Date().toISOString();
  await upsertMerchantConfig(orgId, {
    provider: FORWARD_PROVIDER,
    forward: {
      account_id: accountId,
      boarding_status: "APPROVED",
      processing_enabled: processing,
      payouts_enabled: payouts,
      account_status: status,
      gateway_mid: gatewayMid,
      shared_account: true,
      merchant_portal_hidden: options.hideMerchantPortal === true,
      // Approved before anyone here could be told: no "Payments are on" notification.
      approval_notified_at: now,
      last_event_at: now
    }
  }, { skipFlag: true });
  return paymentsReadiness(orgId);
}
