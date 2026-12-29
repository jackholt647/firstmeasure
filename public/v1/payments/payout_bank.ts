import { getMerchantConfigForOps, upsertMerchantConfig, type MerchantConfig, type PayoutBank, type PayoutBankState } from "./merchant_config.js";
import { getBoardingProvider } from "./providers/index.js";
import type { MerchantBoardingAdapter, ProviderAccount, ProviderBankAccount } from "./providers/types.js";

/**
 * The bank account a company is paid out to (docs/architecture/payments.md, "The payout bank account").
 *
 * `payouts_enabled` on Forward's account does not mean a bank is linked: an approved account without one has it on, and
 * its payouts wait at Forward. So whether money can reach the company is read here, from the account's payout bank and
 * the bank accounts of its business, and recorded on the merchant config. Bank numbers are typed only on Forward's own
 * page; what we keep is its name and last four digits.
 */

const text = (value: unknown) => String(value ?? "").trim();
const upper = (value: unknown) => text(value).toUpperCase();
const last4 = (value: unknown) => text(value).replace(/\D/g, "").slice(-4);

/** States only the company can settle. `checking` waits for Forward; "" is not known, so nothing is said. */
export const BANK_NEEDS_COMPANY: readonly PayoutBankState[] = ["none", "information", "failed"];

/** Whether the organization has to do something about its payout bank. An organization charging through somebody else's account never does. */
export function payoutBankNeedsCompany(config: MerchantConfig | null | undefined) {
  const forward = config?.forward;
  return !!forward && !forward.shared_account && !!forward.account_id && BANK_NEEDS_COMPANY.includes(forward.payout_bank.state);
}

export function readPayoutBank(account: ProviderAccount | null, banks: ProviderBankAccount[]): Omit<PayoutBank, "checked_at"> {
  const raw = account?.raw ?? {};
  const live = banks.filter((bank) => !bank.removed_at && upper(bank.status) !== "DISABLED");
  const say = (state: PayoutBankState, bank?: ProviderBankAccount, comments = "") => ({ state, last4: bank ? bank.last4 : last4(raw.bank_account_mask), name: bank ? bank.name : "", comments });
  const payout = text(raw.bank_account_id), own = live.find((bank) => bank.id === payout);
  if (payout) {
    const status = upper(raw.bank_account_validation_status || own?.validation_status);
    if (status === "VALIDATION_FAILED") return say("failed", own);
    if (status === "VALIDATION_INFO_REQUESTED") return say("information", own, own?.needs_info_comments);
    return say("linked", own);
  }
  const found = (test: (bank: ProviderBankAccount) => boolean) => live.find(test);
  const asked = found((bank) => upper(bank.validation_status) === "VALIDATION_INFO_REQUESTED" || !!bank.needs_info_comments || bank.needs_info_documents.length > 0);
  // Validated but not the account's payout bank yet: Forward still has to switch it on.
  const waiting = found((bank) => upper(bank.validation_status) !== "VALIDATION_FAILED");
  if (asked) return say("information", asked, asked.needs_info_comments);
  if (waiting) return say("checking", waiting);
  return live.length ? say("failed", live[0]) : { state: "none", last4: "", name: "", comments: "" };
}

export async function recordPayoutBank(orgId: string, config: MerchantConfig, bank: Omit<PayoutBank, "checked_at">) {
  const now = config.forward.payout_bank;
  const changed = now.state !== bank.state || now.last4 !== bank.last4 || now.name !== bank.name || now.comments !== bank.comments;
  if (changed) await upsertMerchantConfig(orgId, { forward: { payout_bank: { ...bank, checked_at: new Date().toISOString() } } }, { skipFlag: true });
  return changed;
}

/** Reads the payout bank from the processor and records it. True when it changed. Throws when the processor cannot be read. */
export async function syncPayoutBank(orgId: string, options: { account?: ProviderAccount | null; boarding?: MerchantBoardingAdapter } = {}) {
  const config = await getMerchantConfigForOps(orgId);
  if (!config?.forward.account_id || config.forward.shared_account) return false;
  const boarding = options.boarding ?? await getBoardingProvider(orgId);
  if (!boarding) return false;
  const account = options.account ?? await boarding.getAccount(config.forward.account_id);
  const businessId = text(config.forward.business_id || account.business_id);
  // One partner key sees every merchant's banks: only this business's count.
  const banks = businessId ? (await boarding.listBankAccounts({ business_id: businessId, limit: 100 })).filter((bank) => bank.business_id === businessId) : [];
  return recordPayoutBank(orgId, config, readPayoutBank(account, banks));
}

/**
 * Forward's own page for linking a bank account: the bank step of its hosted application. Forward shows it after the
 * application is submitted and keeps it open afterwards; it asks for the account, then for a document when it wants one,
 * and returns to our finishing page. Seen working in the sandbox on 2026-12-29, with and without a return address.
 * Forward documents no address for it, so an application without a hosted link answers "" and the caller offers the
 * merchant portal's bank page instead.
 */
export async function payoutBankLink(orgId: string): Promise<string> {
  const config = await getMerchantConfigForOps(orgId);
  if (!config?.forward.application_id || config.forward.shared_account) return "";
  const boarding = await getBoardingProvider(orgId);
  const application = await boarding?.getApplication(config.forward.application_id);
  if (!application || application.status !== "APPROVED") return "";
  try {
    const link = new URL(text(application.raw.application_link_uri));
    return link.protocol === "https:" ? `${link.origin}/${encodeURIComponent(application.id)}/submit-success/setup` : "";
  } catch { return ""; }
}
