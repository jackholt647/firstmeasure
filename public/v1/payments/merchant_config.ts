import { isAppFlagEnabled } from "../platform/app_flags.js";
import { forbidden } from "../platform/errors.js";
import {
  listDocuments,
  listOrganizations,
  readDocument,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import { LOOKUP_KINDS } from "../platform/lookup_keys.js";
import { lookupOrScan } from "../platform/lookups.js";
import { env } from "../src/config/env.js";
import { forwardConfigured } from "./providers/forward.js";

/**
 * Per-org merchant processing configuration — a single document per
 * organization describing which acquiring provider the org is boarded with
 * and the provider-side identifiers/state we track (Forward business,
 * application, account, processing plan, boarding + payout status).
 */

export const PAYMENT_MERCHANT_CONFIG_COLLECTION = "payment_merchant_config";
export const MERCHANT_CONFIG_DOC_ID = "default";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function nowIso() {
  return new Date().toISOString();
}

async function requireMoneyFlag(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "platform", "money"))) {
    throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
  }
}

/** Where the payout bank account stands at the processor; "" until it was read (payout_bank.ts). */
export type PayoutBankState = "" | "none" | "checking" | "information" | "failed" | "linked";
export type PayoutBank = {
  state: PayoutBankState;
  last4: string;
  name: string;
  /** What the processor asks for, in its words (state `information`). */
  comments: string;
  checked_at: string;
};
const PAYOUT_BANK_STATES: readonly PayoutBankState[] = ["", "none", "checking", "information", "failed", "linked"];

export type ForwardMerchantConfig = {
  business_id: string;
  application_id: string;
  account_id: string;
  processing_plan_id: string;
  /**
   * Plan change requested by boarding ops while the provider-side application
   * is no longer mutable (post-approval plan switches are rep-mediated for
   * Forward). Cleared when a plan assignment is applied.
   */
  pending_plan_id: string;
  /**
   * Latest hosted-application link (Forward's mandatory submission surface).
   * Persisted so the Payments pane can re-offer the same URL until it
   * expires; regenerated on demand after expiry (14-day links).
   */
  application_link_url: string;
  application_link_expires_at: string;
  boarding_status: string;
  /** When the org-facing "payments approved" notification went out (dedupe). */
  approval_notified_at: string;
  processing_enabled: boolean;
  /** Forward's switch for paying out. It can be on with no bank account linked: `payout_bank` says whether money can arrive. */
  payouts_enabled: boolean;
  payout_bank: PayoutBank;
  enabled_rails: { card: boolean; bank: boolean; wallets: boolean; terminals: boolean };
  /** False until the organization first chooses rails; card and bank default on. */
  enabled_rails_set: boolean;
  /** Forward account status (BOARDING until the gateway is set up) and gateway id. */
  account_status: string;
  gateway_mid: string;
  gateway_updated_at: string;
  /** When the newest application event happened at Forward (older redeliveries are ignored). */
  application_event_at: string;
  last_event_at: string;
  /**
   * The account belongs to another organization and this one only charges
   * through it (development: every demo organization shares one Forward
   * sandbox account, payments.md "A shared sandbox account"). Its account and
   * application events go to the owner, never here.
   */
  shared_account: boolean;
  /** Settings › Money leaves out Forward's merchant portal (Accounts, Manage) and no portal login is minted. */
  merchant_portal_hidden: boolean;
  /**
   * How a shared-account organization presents its merchant account in
   * Settings › Money (development only, set by whoever connected it, for
   * example the demo company): the shared account's id and its owner's bank
   * are not this organization's, so they are never shown to it. Display only:
   * nothing charges, pays out or routes by these values.
   */
  display: MerchantDisplay;
};

export type MerchantDisplay = {
  account_label: string;
  plan_name: string;
  /** Gateway state to show (the shared account's own boarding is its owner's business). */
  gateway_label: string;
  bank_name: string;
  bank_account_type: string;
  bank_last4: string;
};

function normalizeDisplay(value: unknown): MerchantDisplay {
  const display = asObject(value);
  return {
    account_label: cleanText(display.account_label),
    plan_name: cleanText(display.plan_name),
    gateway_label: cleanText(display.gateway_label),
    bank_name: cleanText(display.bank_name),
    bank_account_type: cleanText(display.bank_account_type),
    bank_last4: cleanText(display.bank_last4).replace(/\D/g, "").slice(-4)
  };
}

export type MerchantConfig = {
  id: string;
  provider: string;
  forward: ForwardMerchantConfig;
  created_at: string;
  updated_at: string;
};

function normalizeRails(value: unknown): ForwardMerchantConfig["enabled_rails"] {
  const rails = asObject(value);
  return {
    card: rails.card === true,
    bank: rails.bank === true,
    wallets: rails.wallets === true,
    terminals: rails.terminals === true
  };
}

function normalizePayoutBank(value: unknown): PayoutBank {
  const bank = asObject(value), state = cleanText(bank.state) as PayoutBankState;
  return {
    state: PAYOUT_BANK_STATES.includes(state) ? state : "",
    last4: cleanText(bank.last4).replace(/\D/g, "").slice(-4),
    name: cleanText(bank.name),
    comments: cleanText(bank.comments),
    checked_at: cleanText(bank.checked_at)
  };
}

function normalizeForward(value: unknown): ForwardMerchantConfig {
  const forward = asObject(value);
  return {
    business_id: cleanText(forward.business_id),
    application_id: cleanText(forward.application_id),
    account_id: cleanText(forward.account_id),
    processing_plan_id: cleanText(forward.processing_plan_id),
    pending_plan_id: cleanText(forward.pending_plan_id),
    application_link_url: cleanText(forward.application_link_url),
    application_link_expires_at: cleanText(forward.application_link_expires_at),
    boarding_status: cleanText(forward.boarding_status),
    approval_notified_at: cleanText(forward.approval_notified_at),
    processing_enabled: forward.processing_enabled === true,
    payouts_enabled: forward.payouts_enabled === true,
    payout_bank: normalizePayoutBank(forward.payout_bank),
    enabled_rails: normalizeRails(forward.enabled_rails),
    enabled_rails_set: forward.enabled_rails_set === true,
    account_status: cleanText(forward.account_status),
    gateway_mid: cleanText(forward.gateway_mid),
    gateway_updated_at: cleanText(forward.gateway_updated_at),
    application_event_at: cleanText(forward.application_event_at),
    last_event_at: cleanText(forward.last_event_at),
    shared_account: forward.shared_account === true,
    merchant_portal_hidden: forward.merchant_portal_hidden === true,
    display: normalizeDisplay(forward.display)
  };
}

function normalizeConfig(doc: unknown): MerchantConfig {
  const source = asObject(doc);
  const data = asObject(source.data);
  return {
    id: MERCHANT_CONFIG_DOC_ID,
    provider: cleanText(data.provider),
    forward: normalizeForward(data.forward),
    created_at: cleanText(source.created_at || data.created_at),
    updated_at: cleanText(source.updated_at || data.updated_at)
  };
}

async function readMerchantConfigDoc(orgId: string) {
  try {
    return await readDocument(orgId, PAYMENT_MERCHANT_CONFIG_COLLECTION, MERCHANT_CONFIG_DOC_ID);
  } catch {
    return null;
  }
}

/**
 * Which provider a fresh organization should board with when no explicit
 * choice was ever stored: the real Forward integration when its env keys are
 * configured, otherwise the in-process mock simulator. Boarding Ops
 * set-provider always overrides this by storing an explicit value.
 */
export function defaultMerchantProvider(): string {
  // The simulator never becomes an organization's processor on production
  // data, even when the Forward keys are missing there.
  if (forwardConfigured() || env.dataEnvironment === "production") return "forward";
  return "mock";
}

export async function getMerchantConfig(orgId: string): Promise<MerchantConfig> {
  await requireMoneyFlag(orgId);
  const config = normalizeConfig(await readMerchantConfigDoc(orgId));
  if (config.provider) return config;
  // First read-or-create for a Money org with no stored provider: persist the
  // environment default so boarding "just works" on a fresh org (the wizard
  // can create an application without a Boarding-Ops set-provider step).
  // Concurrent first reads (a fresh org's pane fires several payments calls
  // at once) can race the persist write; the loser serves the same default
  // without persisting and the next read finds the stored document.
  try {
    return await upsertMerchantConfig(orgId, { provider: defaultMerchantProvider() }, { skipFlag: true });
  } catch {
    return { ...config, provider: defaultMerchantProvider() };
  }
}

/**
 * Boarding-ops (FirstMate staff) read: returns the org's merchant config
 * without requiring the org's Money app flag, or null when the org has no
 * merchant-config document at all. Staff tooling must see every org's
 * boarding state regardless of which apps the org has switched on.
 */
export async function getMerchantConfigForOps(orgId: string): Promise<MerchantConfig | null> {
  const doc = await readMerchantConfigDoc(orgId);
  return doc ? normalizeConfig(doc) : null;
}

export async function upsertMerchantConfig(orgId: string, patch: JsonObject, options: { skipFlag?: boolean } = {}): Promise<MerchantConfig> {
  // Webhook-driven boarding updates may land before the org's Money app is
  // switched on, mirroring the skipFlag convention in payments/storage.ts.
  if (!options.skipFlag) await requireMoneyFlag(orgId);
  const existing = normalizeConfig(await readMerchantConfigDoc(orgId));
  const now = nowIso();
  const patchForward = asObject(patch.forward);
  const data: JsonObject = {
    id: MERCHANT_CONFIG_DOC_ID,
    provider: patch.provider !== undefined ? cleanText(patch.provider) : existing.provider,
    forward: normalizeForward({
      ...existing.forward,
      ...patchForward,
      ...(patchForward.enabled_rails !== undefined
        ? {
            // The first choice starts from the defaults (card and bank on).
            enabled_rails: {
              ...(existing.forward.enabled_rails_set ? existing.forward.enabled_rails : { card: true, bank: true, wallets: false, terminals: false }),
              ...asObject(patchForward.enabled_rails)
            },
            enabled_rails_set: true
          }
        : { enabled_rails: existing.forward.enabled_rails })
    }),
    created_at: existing.created_at || now,
    updated_at: now
  };
  const doc = await upsertDocument(orgId, PAYMENT_MERCHANT_CONFIG_COLLECTION, {
    id: MERCHANT_CONFIG_DOC_ID,
    data,
    metadata: { kind: "payment_merchant_config", provider: cleanText(data.provider) }
  }, { replace: true });
  return normalizeConfig(doc);
}

/**
 * Fires the one-time org-facing "payments are on" notification once the
 * application is approved AND Forward has processing enabled on the account
 * (an approval without processing cannot take a payment yet). Called from
 * every path that can learn about either (application webhook, account
 * webhook, and the webhookless sync) — the `approval_notified_at` stamp keeps
 * it to exactly one notification. Payouts are not mentioned: they can still
 * be switching on, and the money onboarding attention entry says so while
 * Forward reports them off. The click lands on Settings › Money › Payments.
 *
 * It goes to everyone who can manage company settings (who set payments up),
 * one notification per branch: a notification with no recipients reaches
 * nobody, which is how earlier approvals went unseen.
 */
export async function maybeNotifyMerchantApproved(orgId: string) {
  const config = await getMerchantConfigForOps(orgId);
  if (!config || config.forward.boarding_status !== "APPROVED" || !config.forward.processing_enabled || config.forward.approval_notified_at) return;
  const { backgroundAuthContext, hasPermission } = await import("../platform/auth.js");
  const audiences = new Map<string, string[]>();
  for (const user of await listDocuments(orgId, "users")) {
    const data = asObject(user.data);
    if (data.disabled === true || data.deleted === true || ["disabled", "inactive", "removed"].includes(cleanText(data.status))) continue;
    const auth = await backgroundAuthContext(orgId, user.id).catch(() => null);
    if (!auth || !hasPermission(auth, "manage_company_settings")) continue;
    const branch = auth.branchId || "default";
    audiences.set(branch, [...(audiences.get(branch) || []), user.id]);
  }
  await upsertMerchantConfig(orgId, { forward: { approval_notified_at: nowIso() } }, { skipFlag: true });
  const { createPlatformNotification } = await import("../platform/api.js");
  for (const [branch, users] of audiences) {
    await createPlatformNotification(orgId, {
      id: branch === "default" ? "merchant_processing_approved" : `merchant_processing_approved_${branch}`,
      title: "Payments are on — you can take card and bank payments.",
      body: "Your merchant account is approved. Customers can now pay you online.",
      kind: "merchant_approved",
      source: "payments",
      target_user_ids: users,
      branch_id: branch,
      push: true,
      frontend_action: { kind: "open_payment_settings" }
    });
  }
}

/**
 * Resolves which organization a provider-side event belongs to: the one whose
 * merchant-config document names the Forward account, application, or business
 * id. Webhooks arrive unauthenticated and carry only provider identifiers, so
 * this is the routing seam. The lookup index names the organizations to read
 * (platform/lookup_keys.ts); each one's stored config is still checked. Skips
 * the money flag on purpose: boarding events may arrive before an org's Money
 * app is switched on.
 *
 * Several organizations can name one account when all but its owner share it
 * (`shared_account`). Then a payment-side event goes to the sharing
 * organization it names (`organizationId`, our id echoed in `user_fields`) or
 * whose records it refers to (`belongs`), and anything else to the owner.
 */
export async function findOrganizationByForwardIds(ids: {
  account_id?: string;
  application_id?: string;
  business_id?: string;
}, options: { organizationId?: string; belongs?: (orgId: string) => Promise<boolean> } = {}): Promise<{ orgId: string; config: MerchantConfig } | null> {
  const accountId = cleanText(ids.account_id);
  const applicationId = cleanText(ids.application_id);
  const businessId = cleanText(ids.business_id);
  if (!accountId && !applicationId && !businessId) return null;
  const among = (orgIds: string[]) => forwardMatchAmong(orgIds, { accountId, applicationId, businessId }, options);
  return lookupOrScan<{ orgId: string; config: MerchantConfig } | null>({
    name: "forward_merchant",
    keys: [
      ...(accountId ? [{ kind: LOOKUP_KINDS.forwardAccount, key: accountId }] : []),
      ...(applicationId ? [{ kind: LOOKUP_KINDS.forwardApplication, key: applicationId }] : []),
      ...(businessId ? [{ kind: LOOKUP_KINDS.forwardBusiness, key: businessId }] : [])
    ],
    // Rows come in listOrganizations order, so the owner and the sharers are met in the order the scan met them.
    match: async (rows) => among([...new Set(rows.map((row) => row.orgId))]),
    scan: async () => among((await listOrganizations()).map((organization) => cleanText(asObject(organization).id))),
    miss: () => null
  });
}

async function forwardMatchAmong(
  orgIds: string[],
  { accountId, applicationId, businessId }: { accountId: string; applicationId: string; businessId: string },
  options: { organizationId?: string; belongs?: (orgId: string) => Promise<boolean> }
): Promise<{ orgId: string; config: MerchantConfig } | null> {
  const matches: { orgId: string; config: MerchantConfig }[] = [];
  for (const orgId of orgIds) {
    if (!orgId) continue;
    const doc = await readMerchantConfigDoc(orgId);
    if (!doc) continue;
    const config = normalizeConfig(doc);
    if ((accountId && config.forward.account_id === accountId)
      || (applicationId && config.forward.application_id === applicationId)
      || (businessId && config.forward.business_id === businessId)) {
      // The usual case, one organization per account, stops at its owner.
      if (!config.forward.shared_account && !options.belongs && !options.organizationId) return { orgId, config };
      matches.push({ orgId, config });
    }
  }
  if (!matches.length) return null;
  const named = cleanText(options.organizationId);
  const sharers = matches.filter((match) => match.config.forward.shared_account);
  const owner = matches.find((match) => !match.config.forward.shared_account) || null;
  if (!sharers.length) return owner;
  if (named) {
    const match = matches.find((entry) => entry.orgId === named);
    if (match) return match;
  }
  if (options.belongs) {
    for (const match of sharers) if (await options.belongs(match.orgId).catch(() => false)) return match;
  }
  return owner;
}
