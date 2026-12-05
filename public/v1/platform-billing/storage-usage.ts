/**
 * Everything an organization stores, measured per kind of data. Storage billing and the storage allowance read
 * this total, so every place that keeps an organization's bytes is a source here (docs/architecture/platform-billing.md,
 * "Usage and storage"). A source reports bytes per category; a source that fails is reported, never counted as zero
 * silently. Reads only: nothing here writes a record.
 */
import { mediaStorageByKind } from "../platform/storage.js";

export const STORAGE_CATEGORIES = [
  { id: "photos", label: "Photos" },
  { id: "videos", label: "Videos" },
  { id: "audio", label: "Audio & recordings" },
  { id: "documents", label: "Documents & files" },
  { id: "data", label: "Text & records" }
] as const;
export type StorageCategory = typeof STORAGE_CATEGORIES[number]["id"];
type Amounts = Partial<Record<StorageCategory, { bytes: number; count: number }>>;
type Source = { id: string; label: string; volatile?: boolean; measure: (org: string) => Promise<Amounts> };

const add = (amounts: Amounts, category: StorageCategory, bytes: unknown, count: unknown = 0) => {
  const entry = amounts[category] || (amounts[category] = { bytes: 0, count: 0 });
  entry.bytes += Math.max(0, Number(bytes) || 0);
  entry.count += Math.max(0, Number(count) || 0);
};

const PHOTO_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "tif", "tiff", "bmp", "avif"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "m4v", "avi", "mkv"]);
const AUDIO_EXT = new Set(["mp3", "wav", "m4a", "ogg", "aac"]);
const DATA_EXT = new Set(["json", "xml", "txt", "csv", ""]);
function categoryForExtension(ext: string): StorageCategory {
  if (PHOTO_EXT.has(ext)) return "photos";
  if (VIDEO_EXT.has(ext)) return "videos";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (DATA_EXT.has(ext)) return "data";
  return "documents";
}

/** Each place an organization's bytes are kept. Media covers uploads of every app (photos, document PDFs,
 * attachments, receipts, logos, audio notes): those must not be counted again from the records that point at them. */
const SOURCES: Source[] = [
  {
    id: "media", label: "Uploaded photos, videos and files", volatile: true,
    async measure(org) {
      const amounts: Amounts = {};
      for (const [kind, value] of Object.entries(await mediaStorageByKind(org))) {
        add(amounts, kind === "image" ? "photos" : kind === "video" ? "videos" : kind === "audio" ? "audio" : "documents", value.bytes, value.count);
      }
      return amounts;
    }
  },
  {
    id: "firstmeasure_reports", label: "Measurement reports",
    async measure(org) {
      const amounts: Amounts = {};
      for (const row of await (await import("../src/storage/artifact_catalog.js")).organizationArtifactBytes(org)) add(amounts, categoryForExtension(row.ext), row.bytes, row.files);
      return amounts;
    }
  },
  {
    id: "call_recordings", label: "Call recordings and voicemail",
    async measure(org) {
      const db = (await import("../messaging/communications_storage.js")).getCommunicationsDatabase();
      const row = await db.prepare(
        "SELECT COUNT(*) AS items, COALESCE(SUM(CAST(json_extract(data_json,'$.bytes') AS INTEGER)),0) AS bytes FROM customer_call_artifacts WHERE organization_id=? AND kind IN ('recording','voicemail') AND state='ready'",
        "SELECT COUNT(*) AS items, COALESCE(SUM(NULLIF(data_json::jsonb->>'bytes','')::bigint),0) AS bytes FROM customer_call_artifacts WHERE organization_id=? AND kind IN ('recording','voicemail') AND state='ready'"
      ).get(org);
      const amounts: Amounts = {}; add(amounts, "audio", row?.bytes, row?.items); return amounts;
    }
  },
  {
    id: "payroll_exports", label: "Payroll exports",
    async measure(org) {
      const db = (await import("../payroll/storage.js")).getPayrollDatabase();
      const row = await db.prepare(
        "SELECT COUNT(*) AS items, COALESCE(SUM(length(content_blob)),0) AS bytes FROM payroll_artifacts WHERE organization_id=?",
        "SELECT COUNT(*) AS items, COALESCE(SUM(octet_length(content_blob)),0) AS bytes FROM payroll_artifacts WHERE organization_id=?"
      ).get(org);
      const amounts: Amounts = {}; add(amounts, "documents", row?.bytes, row?.items); return amounts;
    }
  },
  {
    id: "document_history", label: "Document version history",
    async measure(org) {
      const db = (await import("../documents/versions/history.js")).documentHistoryDatabase();
      const revisions = await db.prepare("SELECT COALESCE(SUM(stored_bytes),0) AS bytes FROM document_revisions WHERE organization_id=?").get(org);
      const heads = await db.prepare(
        "SELECT COUNT(*) AS items, COALESCE(SUM(length(state)+COALESCE(length(parent_state),0)),0) AS bytes FROM document_revision_heads WHERE organization_id=?",
        "SELECT COUNT(*) AS items, COALESCE(SUM(octet_length(state)+COALESCE(octet_length(parent_state),0)),0) AS bytes FROM document_revision_heads WHERE organization_id=?"
      ).get(org);
      const amounts: Amounts = {}; add(amounts, "data", Number(revisions?.bytes || 0) + Number(heads?.bytes || 0), heads?.items); return amounts;
    }
  },
  {
    id: "messages", label: "Emails and text messages",
    async measure(org) {
      const db = (await import("../messaging/communications_storage.js")).getCommunicationsDatabase();
      const row = await db.prepare(
        "SELECT COUNT(*) AS items, COALESCE(SUM(length(CAST(subject AS BLOB))+length(CAST(text_body AS BLOB))+length(CAST(html_body AS BLOB))+length(CAST(metadata_json AS BLOB))),0) AS bytes FROM communication_messages WHERE organization_id=?",
        "SELECT COUNT(*) AS items, COALESCE(SUM(octet_length(subject)+octet_length(text_body)+octet_length(html_body)+octet_length(metadata_json)),0) AS bytes FROM communication_messages WHERE organization_id=?"
      ).get(org);
      const amounts: Amounts = {}; add(amounts, "data", row?.bytes, row?.items); return amounts;
    }
  },
  {
    id: "location_history", label: "Location history",
    async measure(org) {
      const usage = await (await import("../assignee-tracking/store.js")).storageUsage(org);
      const amounts: Amounts = {}; add(amounts, "data", usage.bytes, usage.items); return amounts;
    }
  },
  {
    id: "records", label: "Projects, contacts, documents and other records",
    async measure(org) {
      const { isFirstMeasurePostgresEnabled, queryPostgres } = await import("../src/database/postgres.js");
      const amounts: Amounts = {};
      // Local file storage keeps records as JSON files; only the shared database is measured.
      if (!isFirstMeasurePostgresEnabled()) return amounts;
      const result = await queryPostgres<{ items: string; bytes: string }>(`SELECT COUNT(*)::text AS items, COALESCE(SUM(pg_column_size(document)),0)::text AS bytes FROM (
          SELECT document FROM platform_documents WHERE organization_id=$1
          UNION ALL SELECT document FROM platform_branch_modules WHERE organization_id=$1
          UNION ALL SELECT document FROM platform_media_markup WHERE organization_id=$1
        ) records`, [org]);
      add(amounts, "data", result.rows[0]?.bytes, result.rows[0]?.items);
      return amounts;
    }
  }
];

export type StorageUsage = {
  organization_id: string;
  used_bytes: number;
  categories: Array<{ id: StorageCategory; label: string; bytes: number; count: number }>;
  sources: Array<{ id: string; label: string; bytes: number; error?: string }>;
  complete: boolean;
  measured_at: string;
};

const STABLE_TTL_MS = 10 * 60 * 1000;
const stableCache = new Map<string, { at: number; value: Promise<Array<{ source: Source; amounts?: Amounts; error?: string }>> }>();

async function measureSources(org: string, sources: Source[]) {
  return Promise.all(sources.map(async (source) => {
    try { return { source, amounts: await source.measure(org) }; }
    catch (error) { return { source, error: error instanceof Error ? error.message : "Could not measure" }; }
  }));
}

/** Media is measured on every call; slower stores are cached for ten minutes per process (fresh skips the cache). */
export async function organizationStorageUsage(org: string, options: { fresh?: boolean } = {}): Promise<StorageUsage> {
  const stable = SOURCES.filter((source) => !source.volatile);
  let cached = stableCache.get(org);
  if (options.fresh || !cached || Date.now() - cached.at > STABLE_TTL_MS) {
    cached = { at: Date.now(), value: measureSources(org, stable) };
    stableCache.set(org, cached);
    cached.value.catch(() => stableCache.delete(org));
  }
  const results = [...await measureSources(org, SOURCES.filter((source) => source.volatile)), ...await cached.value];
  const totals = new Map<StorageCategory, { bytes: number; count: number }>(STORAGE_CATEGORIES.map((c) => [c.id, { bytes: 0, count: 0 }]));
  const sources = SOURCES.map((source) => {
    const result = results.find((entry) => entry.source === source)!;
    let bytes = 0;
    for (const [category, value] of Object.entries(result.amounts || {}) as Array<[StorageCategory, { bytes: number; count: number }]>) {
      const total = totals.get(category)!; total.bytes += value.bytes; total.count += value.count; bytes += value.bytes;
    }
    return { id: source.id, label: source.label, bytes, ...(result.error ? { error: result.error } : {}) };
  });
  return {
    organization_id: org,
    used_bytes: sources.reduce((sum, source) => sum + source.bytes, 0),
    categories: STORAGE_CATEGORIES.map((c) => ({ id: c.id, label: c.label, ...totals.get(c.id)! })),
    sources,
    complete: !sources.some((source) => source.error),
    measured_at: new Date().toISOString()
  };
}

/** Free storage every organization gets before paid storage, in bytes (the `platform.free_storage_gb` setting). */
export async function freeStorageBytes(org: string) {
  const values = await (await import("../platform/capabilities.js")).rawCapabilityValues(org);
  const gb = Number(values["platform.free_storage_gb"] ?? 2);
  return Math.max(0, Number.isFinite(gb) ? gb : 2) * 1073741824;
}

/** Where an organization stands against its allowance (GP-526): `near` from 90 %, `over` while it uses the extra
 * storage it was given, `full` once that is used too (uploads stop). Without an enforced allowance it is always `ok`. */
export function storageState(used: number, allowance: number | null, grace: number, given: { given_at: string } | null) {
  const state = allowance === null ? "ok"
    : used >= allowance + grace ? "full"
      : used > allowance ? "over"
        : allowance > 0 && used >= allowance * 0.9 ? "near" : "ok";
  return {
    state: state as "ok" | "near" | "over" | "full",
    percent_used: allowance ? Math.floor((used / allowance) * 100) : 0,
    grace_bytes: allowance === null ? 0 : grace,
    grace_given_at: given?.given_at || null
  };
}

/** What Billing › Storage shows: what is stored by kind, what is free, the storage plan and what storage costs. */
export async function storageSummary(org: string, options: { fresh?: boolean } = {}) {
  const [{ records }, { storageAllowance, storageGraceBytes, storageGraceGiven }, service, { organizationProfile }] = await Promise.all([
    import("./storage.js"), import("./storage-allowance.js"), import("./service.js"), import("../commerce/profile.js")
  ]);
  const [usage, free, allowance, grace, subscriptions, prices, profile, estimate] = await Promise.all([
    organizationStorageUsage(org, options), freeStorageBytes(org), storageAllowance(org), storageGraceBytes(org),
    records<any>(org, "subscription"), service.catalog(), organizationProfile(org), service.estimate(org, new Date().toISOString().slice(0, 7))
  ]);
  const now = new Date().toISOString();
  const plan = subscriptions.find((s) => s.price?.allowances?.storage_bytes !== undefined && s.starts_at <= now && (!s.ends_at || s.ends_at > now)) || null;
  const planBytes = Number(plan?.price?.allowances?.storage_bytes || 0);
  const included = allowance ?? Math.max(free, planBytes);
  const usageLines = (estimate.lines || []).filter((line: any) => line.meter === "storage.bytes");
  return {
    ...usage,
    free_bytes: free,
    allowance_bytes: included,
    available_bytes: Math.max(0, included - usage.used_bytes),
    over_bytes: Math.max(0, usage.used_bytes - included),
    enforced: allowance !== null,
    ...storageState(usage.used_bytes, allowance, grace, allowance === null ? null : await storageGraceGiven(org, allowance)),
    purchasable: prices.some((p: any) => p.product_id === "storage" || p.allowances?.storage_bytes !== undefined),
    plan: plan ? {
      id: plan.id, name: plan.price.name, storage_bytes: planBytes, monthly_cents: plan.price.monthly_cents,
      currency: plan.price.currency || profile.currency, minor_digits: plan.price.minor_digits ?? profile.minor_digits,
      renews_at: plan.ends_at ? null : plan.paid_through || null, ends_at: plan.ends_at || null
    } : null,
    usage_charges: usageLines.map((line: any) => ({ label: line.label, amount_cents: line.amount_cents })),
    monthly_cents: Number(plan && !plan.ends_at ? plan.price.monthly_cents : 0) + usageLines.reduce((sum: number, line: any) => sum + Number(line.amount_cents || 0), 0),
    currency: plan?.price?.currency || (usageLines.length ? estimate.currency : profile.currency),
    minor_digits: plan?.price?.minor_digits ?? (usageLines.length ? estimate.minor_digits : profile.minor_digits)
  };
}
