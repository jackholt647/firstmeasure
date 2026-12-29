import { getMerchantConfigForOps, maybeNotifyMerchantApproved, upsertMerchantConfig } from "./merchant_config.js";
import { syncPayoutBank } from "./payout_bank.js";
import { getBoardingProvider } from "./providers/index.js";
import type { ProviderAccount, ProviderApplication } from "./providers/types.js";

type JsonObject = Record<string, unknown>;
const cleanText = (value: unknown) => (typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim());

/**
 * Reads the organization's application (and, once approved, its account) from
 * the processor and records what changed: status, account id, processing,
 * payouts and the payout bank account. Webhooks normally carry this; reading it here covers an
 * organization whose webhook has not arrived (or is not registered, as on
 * development). Settings › Payments calls it on view, and the readiness check
 * calls it for an organization that has applied but is not ready yet.
 */
export async function syncBoardingFromProvider(orgId: string, applicationId = ""): Promise<{ application: ProviderApplication | null; changed: boolean }> {
  const config = await getMerchantConfigForOps(orgId);
  const trackedId = cleanText(config?.forward.application_id);
  const id = cleanText(applicationId) || trackedId;
  if (!config || !id) return { application: null, changed: false };
  const boarding = await getBoardingProvider(orgId);
  if (!boarding) return { application: null, changed: false };
  const application = await boarding.getApplication(id);
  if (trackedId !== application.id) return { application, changed: false };
  const tracked = cleanText(config.forward.boarding_status);
  const live = cleanText(application.status);
  const patch: JsonObject = {};
  let seen: ProviderAccount | null = null;
  if (live && live !== tracked) patch.boarding_status = live;
  if (live === "APPROVED") {
    let accountId = cleanText(config.forward.account_id);
    if (!accountId) {
      const accounts = await boarding.listAccounts({ business_id: cleanText(config.forward.business_id) || undefined }).catch(() => []);
      const account = accounts.find((entry) => cleanText(entry.external_account_id) === orgId
        || (cleanText(config.forward.business_id) && cleanText(entry.business_id) === cleanText(config.forward.business_id)));
      if (account) {
        accountId = account.id;
        seen = account;
        patch.account_id = account.id;
        patch.processing_enabled = account.processing_enabled;
        patch.payouts_enabled = account.payouts_enabled;
      }
    } else if (!config.forward.processing_enabled || !config.forward.payouts_enabled || config.forward.payout_bank.state !== "linked") {
      const account = seen = await boarding.getAccount(accountId).catch(() => null);
      if (account) {
        if (account.processing_enabled !== config.forward.processing_enabled) patch.processing_enabled = account.processing_enabled;
        if (account.payouts_enabled !== config.forward.payouts_enabled) patch.payouts_enabled = account.payouts_enabled;
      }
    }
  }
  const changed = Object.keys(patch).length > 0;
  if (changed) await upsertMerchantConfig(orgId, { forward: patch }, { skipFlag: true });
  const bankChanged = seen ? await syncPayoutBank(orgId, { account: seen, boarding }).catch(() => false) : false;
  if (changed && live === "APPROVED") await maybeNotifyMerchantApproved(orgId).catch(() => null);
  return { application, changed: changed || bankChanged };
}

// At most one processor read per organization per minute from the readiness
// check, so a busy portal never turns into a stream of boarding calls.
const lastReadinessSync = new Map<string, number>();
const READINESS_SYNC_SPACING_MS = 60_000;
// Only the bank account is left: the company can already charge, and a bank can wait at the processor for days.
const BANK_SYNC_SPACING_MS = 10 * 60_000;

/** True when it read the processor and something changed. */
export async function refreshBoardingForReadiness(orgId: string, options: { bankOnly?: boolean } = {}) {
  const now = Date.now();
  if (now - (lastReadinessSync.get(orgId) ?? 0) < (options.bankOnly ? BANK_SYNC_SPACING_MS : READINESS_SYNC_SPACING_MS)) return false;
  lastReadinessSync.set(orgId, now);
  return (await syncBoardingFromProvider(orgId).catch(() => ({ changed: false }))).changed;
}

