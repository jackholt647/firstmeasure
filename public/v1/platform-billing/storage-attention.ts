/**
 * Storage in the attention banner feed (GP-526): from 90 % of the allowance a banner says so and offers more storage;
 * past the allowance it says the extra storage was given, and once that is used too, that uploads have stopped.
 * The feed is read every few seconds by every open page, so the reading is kept for half a minute per organization
 * (and dropped when the extra storage is given, so that banner comes at once).
 */
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { registerAttentionSource } from "../platform/attention.js";

export const STORAGE_ATTENTION_SOURCE = "storage";
const STORAGE_ROUTE = { tab: "company_settings", sub: "billing", settingsView: "storage" };
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Promise<StorageStanding | null> }>();

type StorageStanding = { state: "ok" | "near" | "over" | "full"; percent_used: number; grace_bytes: number; grace_given_at: string | null };

async function standing(org: string): Promise<StorageStanding | null> {
  const [{ storageAllowance, storageGraceBytes, storageGraceGiven }, { organizationStorageUsage, storageState }] = await Promise.all([
    import("./storage-allowance.js"), import("./storage-usage.js")
  ]);
  const allowance = await storageAllowance(org);
  if (allowance === null) return null;
  const [usage, grace, given] = await Promise.all([organizationStorageUsage(org), storageGraceBytes(org), storageGraceGiven(org, allowance)]);
  return storageState(usage.used_bytes, allowance, grace, given);
}

export function forgetStorageStanding(org: string) {
  cache.delete(org);
}

function cachedStanding(org: string) {
  let entry = cache.get(org);
  if (!entry || Date.now() - entry.at > CACHE_MS) {
    entry = { at: Date.now(), value: standing(org) };
    cache.set(org, entry);
    entry.value.catch(() => cache.delete(org));
  }
  return entry.value;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

/** The banner for where the organization stands, worded for whether this person can get more storage. */
export function storageAttentionEntries(standing: StorageStanding | null, auth?: PlatformAuthContext) {
  if (!standing || standing.state === "ok" || !auth) return [];
  const billing = hasPermission(auth, "view_platform_billing|manage_platform_billing|manage_billing");
  const canBuy = hasPermission(auth, "manage_platform_billing|manage_billing");
  // Nearly full is for the people who look after billing; over and full are for everyone adding files. Each outranks
  // the payments setup banner (100): only the first entry gets the bar.
  if (standing.state === "near" && !billing) return [];
  const extra = megabytes(standing.grace_bytes);
  const ask = "Ask a billing administrator to get more storage.";
  const copy = standing.state === "near"
    ? { tone: "orange", priority: 105, title: `You're using ${Math.min(standing.percent_used, 99)}% of your storage`, body: "Get more storage before you run out, or remove files you no longer need." }
    : standing.state === "over"
      ? { tone: "danger", priority: 110, title: "You went over your storage", body: `We've given you ${extra} extra for free so your work isn't interrupted, but you'll need more storage soon.` }
      : standing.grace_given_at
        ? { tone: "danger", priority: 120, title: "You're out of storage", body: `You've used the extra ${extra} too. New photos, videos and files can't be added until you get more storage.` }
        : { tone: "danger", priority: 120, title: "You're out of storage", body: "New photos, videos and files can't be added until you get more storage." };
  return [{
    id: `attention_storage_${standing.state}`,
    key: `storage_${standing.state}`,
    source: STORAGE_ATTENTION_SOURCE,
    priority: copy.priority,
    surfaces: ["topbar", "notification"],
    state: "active",
    tone: copy.tone,
    title: copy.title,
    body: billing ? copy.body : `${copy.body} ${ask}`,
    cta_label: billing ? (canBuy ? "Get more storage" : "View storage") : "",
    frontend_action: billing ? { route: { ...STORAGE_ROUTE } } : {},
    dismissible: { topbar: true }
  }];
}

export function registerStorageAttentionSource() {
  registerAttentionSource(STORAGE_ATTENTION_SOURCE, async (org, ctx) => {
    if (!ctx.auth) return [];
    return storageAttentionEntries(await cachedStanding(org), ctx.auth);
  });
}
