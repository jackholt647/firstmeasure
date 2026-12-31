
import { formatIdentityPhone, identifierLooksLikeEmail, normalizeIdentityPhone } from "./identity_phone.js";

function registrationLockRoot() {
  return path.join(authIndexRoot(), "registration_locks");
}

function identityLockRoot() {
  return path.join(authIndexRoot(), "identity_locks");
}

async function writeJsonExclusive(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

async function withFileLock<T>(lockPath: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      await mkdir(lockPath);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const lockStat = await stat(lockPath);
        if (Date.now() - lockStat.mtimeMs > 120_000) {
          await rm(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw statError;
      }
      if (Date.now() >= deadline) {
        throw conflict("registration_in_progress", "Account registration is already in progress. Please try again.");
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { recursive: true, force: true });
  }
}
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { env } from "../src/config/env.js";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { COMPANY_DOCUMENT_COLLECTIONS, companyCached, PLATFORM_SCOPE } from "./company-cache.js";
import { isSpacesArtifactStorageEnabled } from "../src/storage/project_artifacts.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { mediaNeedsVideoPoster, mediaQuality, mediaVariantEntry, uploadThumbnailSettings, VIDEO_POSTER_SIZES } from "./media_variants.js";
import { queryListedDocuments, type DocumentListPage, type DocumentListQuery } from "./list-keys.js";
import { branchModuleLookupCollection, branchModuleLookupKeys, documentLookupKeys, lookupChanges, LOOKUP_BRANCH_MODULES, LOOKUP_DOCUMENT_COLLECTIONS, type LookupKey, type LookupRow } from "./lookup_keys.js";

export type JsonObject = Record<string, unknown>;
export type PlatformCollection = "forms" | "assistant_editor_undo" | "form_submissions" | "form_activity" | "organization_feed_settings" | "organization_departments" | "communication_payloads" | "materials_calculus_ledgers" | "document_tags" | "resource_custom_fields" | "organization_custom_fields" | "notification_devices" | "publication_executions" | "project_datasets" | "project_dataset_revisions" | "document_modules" | "document_module_versions" | "document_module_instances" | "document_module_executions" | "publication_bindings" | "publication_snapshots" | "users" | "projects" | "customers" | "branch" | "notifications" | "attention_banners" | "action_items" | "activity" | "customer_portals" | "public_links" | "calendar_events" | "onboarding_events" | "proposals" | "proposal_snapshots" | "proposal_events" | "material_resource_types" | "material_suppliers" | "labor_pay_sheets" | "labor_commitments" | "labor_completions" | "project_closeouts" | "labor_delivery_settings" | "assignee_units" | "assignee_scheduling_settings" | "assignee_capabilities" | "material_supplier_locations" | "material_lists" | "material_list_versions" | "material_orders" | "material_deliveries" | "material_events" | "material_purchase_order_sequences" | "appointment_bookings" | "recurrence_series" | "recurrence_occurrences" | "payment_schedules" | "payment_obligations" | "payment_transactions" | "payment_allocations" | "payment_intents" | "payment_payables" | "payment_disbursements" | "payment_ledger_events" | "payment_events" | "payment_expense_items" | "payment_expense_overrides" | "payment_receipts" | "payment_invoices" | "payment_credits" | "payment_merchant_config" | "payment_provider_events" | "payment_provider_mock" | "payment_provider_sync" | "payment_payouts" | "payment_disputes" | "payment_saved_methods" | "payment_autopay" | "payment_checkouts" | "financing_applications" | "feedback_requests" | "document_templates" | "document_template_versions" | "documents" | "document_snapshots" | "document_events" | "document_themes" | "document_theme_versions" | "document_widgets" | "document_widget_versions" | "document_branding_versions" | "document_thumbnails" | "document_workflows" | "document_workflow_versions" | "document_folders" | "document_folder_items" | "document_folder_item_versions" | "contact_imports" | "websites" | "website_pages" | "website_page_versions" | "website_events" | "domain_quotes" | "domain_registrations" | "domain_events" | "domain_checkouts" | "project_document_markup" | "project_document_folders" | "invoice_flow_drafts" | "visual_library" | "presentation_activity_settings";

const COLLECTIONS: PlatformCollection[] = ["forms","assistant_editor_undo","form_submissions","form_activity","organization_feed_settings","organization_departments","communication_payloads", "materials_calculus_ledgers","document_tags","resource_custom_fields","organization_custom_fields","notification_devices","publication_executions","project_datasets","project_dataset_revisions","document_modules","document_module_versions","document_module_instances","document_module_executions","publication_bindings","publication_snapshots","users", "projects", "customers", "branch", "notifications", "attention_banners", "action_items", "activity", "customer_portals", "public_links", "calendar_events", "onboarding_events", "proposals", "proposal_snapshots", "proposal_events", "material_resource_types", "material_suppliers", "labor_pay_sheets", "labor_commitments","labor_completions","project_closeouts", "labor_delivery_settings", "assignee_units","assignee_scheduling_settings", "assignee_capabilities", "material_supplier_locations", "material_lists", "material_list_versions", "material_orders", "material_deliveries", "material_events", "material_purchase_order_sequences", "appointment_bookings", "recurrence_series", "recurrence_occurrences", "payment_schedules", "payment_obligations", "payment_transactions", "payment_allocations", "payment_intents", "payment_payables", "payment_disbursements", "payment_ledger_events", "payment_events", "payment_expense_items", "payment_expense_overrides", "payment_receipts", "payment_invoices", "payment_credits", "payment_merchant_config", "payment_provider_events", "payment_provider_mock", "payment_provider_sync", "payment_payouts", "payment_disputes", "payment_saved_methods", "payment_autopay", "payment_checkouts", "financing_applications", "feedback_requests", "document_templates", "document_template_versions", "documents", "document_snapshots", "document_events", "document_themes", "document_theme_versions","document_widgets","document_widget_versions", "document_branding_versions","document_thumbnails", "document_workflows", "document_workflow_versions", "document_folders", "document_folder_items", "document_folder_item_versions", "contact_imports", "websites", "website_pages", "website_page_versions", "website_events", "domain_quotes", "domain_registrations", "domain_events", "domain_checkouts", "project_document_markup", "project_document_folders", "invoice_flow_drafts", "visual_library", "presentation_activity_settings"];
const PLATFORM_SCHEMA_VERSION = 1;

let postgresStoragePromise: Promise<typeof import("./storage_postgres.js")> | null = null;
function postgresStorage() {
  postgresStoragePromise ??= import("./storage_postgres.js");
  return postgresStoragePromise;
}

type StoredDocument = JsonObject & {
  schema_version: number;
  id: string;
  organization_id: string;
  collection: PlatformCollection | "global";
  data: JsonObject;
  metadata: JsonObject;
  revision: number;
  created_at: string;
  updated_at: string;
};

type BranchModuleDocument = JsonObject & {
  schema_version: number;
  id: string;
  organization_id: string;
  branch_id: string;
  module: string;
  data: JsonObject;
  metadata: JsonObject;
  revision: number;
  created_at: string;
  updated_at: string;
};

type MediaVariant = JsonObject & {
  path: string;
  content_type: string;
  file_name: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
};

type MediaUploadOptions = {
  id?: string;
  ownerType?: string;
  ownerId?: string;
  slot?: string;
  collection?: string;
  scope?: string;
  fileName?: string;
  contentType?: string;
  bytes: Buffer;
  replaceSlot?: boolean;
  thumbnails?: unknown;
  compression?: unknown;
  markup?: unknown;
  metadata?: JsonObject;
};

type MediaProcessingSettings = {
  thumbnails: {
    enabled: boolean;
    sizes: number[];
    quality: number;
    format: "webp" | "jpeg" | "png";
    largeOnly: boolean;
    largeThreshold: number;
  };
  compression: {
    enabled: boolean;
    maxWidth: number;
    quality: number;
    format: "webp" | "jpeg" | "png";
    variant: string;
  };
};

function storageRoot() {
  return path.resolve(process.cwd(), env.platformStorageRoot);
}

function organizationsRoot() {
  return path.join(storageRoot(), "organizations");
}

function identitiesRoot() {
  return path.join(storageRoot(), "identities");
}

function authIndexRoot() {
  return path.join(storageRoot(), "auth_index");
}

function sessionsRoot() {
  return path.join(storageRoot(), "sessions");
}

function accountDevicesRoot() {
  return path.join(sessionsRoot(), "account_devices");
}

function emailIndexRoot() {
  return path.join(authIndexRoot(), "email");
}

function sanitizeId(value: string, label = "id") {
  const cleaned = String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!cleaned) throw badRequest(`invalid_${label}`, `${label} must contain at least one letter or number.`);
  return cleaned;
}

function generateId(prefix: string) {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

function generatedDocumentPrefix(collection: PlatformCollection) {
  if (collection === "users") return "user";
  if (collection === "projects") return "project";
  if (collection === "customers") return "customer";
  if (collection === "branch") return "branch";
  if (collection === "notifications") return "notification";
  if (collection === "attention_banners") return "attention";
  if (collection === "action_items") return "action_item";
  if (collection === "activity") return "activity";
  if (collection === "customer_portals") return "customer_portal";
  if (collection === "public_links") return "public_link";
  if (collection === "calendar_events") return "calendar_event";
  if (collection === "onboarding_events") return "onboarding_event";
  if (collection === "proposals") return "proposal";
  if (collection === "proposal_snapshots") return "proposal_snapshot";
  if (collection === "proposal_events") return "proposal_event";
  if (collection === "material_lists") return "material_list";
  if (collection === "material_list_versions") return "material_version";
  if (collection === "material_orders") return "material_order";
  if (collection === "material_deliveries") return "material_delivery";
  if (collection === "material_events") return "material_event";
  if (collection === "recurrence_series") return "recurrence_series";
  if (collection === "recurrence_occurrences") return "recurrence_occurrence";
  if (collection === "payment_schedules") return "payment_schedule";
  if (collection === "payment_obligations") return "payment_obligation";
  if (collection === "payment_transactions") return "payment";
  if (collection === "payment_allocations") return "payment_allocation";
  if (collection === "payment_intents") return "payment_intent";
  if (collection === "payment_payables") return "payment_payable";
  if (collection === "payment_credits") return "payment_credit";
  if (collection === "payment_disbursements") return "payment_disbursement";
  if (collection === "payment_ledger_events") return "payment_ledger";
  if (collection === "payment_events") return "payment_event";
  return "doc";
}

function hashId(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sanitizeFileName(value: unknown, fallback = "upload") {
  const raw = String(value ?? "").trim().replace(/\\/g, "/").split("/").pop() || fallback;
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || fallback;
}

function extensionForMedia(contentType: string, fileName = "") {
  const nameExt = path.extname(fileName).replace(/^\./, "").toLowerCase();
  if (/^[a-z0-9]{2,6}$/.test(nameExt)) return nameExt;
  const normalized = contentType.toLowerCase();
  if (normalized === "image/jpeg") return "jpg";
  if (normalized === "image/png") return "png";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  if (normalized === "image/svg+xml") return "svg";
  if (normalized === "application/pdf") return "pdf";
  if (normalized === "video/mp4") return "mp4";
  if (normalized === "video/webm") return "webm";
  return "bin";
}

function mediaKind(contentType: string) {
  const normalized = contentType.toLowerCase();
  if (normalized.startsWith("image/")) return "image";
  if (normalized.startsWith("video/")) return "video";
  if (normalized === "application/pdf") return "pdf";
  return "file";
}

function markupNumber(value: unknown, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function markupUnit(value: unknown) {
  return Math.max(0, Math.min(1, markupNumber(value)));
}

function markupXml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function markupColor(value: unknown, fallback = "#111111") {
  const color = String(value ?? "").trim();
  return /^(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]+)$/i.test(color) ? color : fallback;
}

function markupArrowParts(item: JsonObject) {
  const x1 = markupUnit(item.x1);
  const y1 = markupUnit(item.y1);
  const x2 = markupUnit(item.x2);
  const y2 = markupUnit(item.y2);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const length = 0.035;
  const spread = Math.PI / 7;
  return [
    { x1, y1, x2, y2 },
    { x1: x2, y1: y2, x2: x2 - Math.cos(angle - spread) * length, y2: y2 - Math.sin(angle - spread) * length },
    { x1: x2, y1: y2, x2: x2 - Math.cos(angle + spread) * length, y2: y2 - Math.sin(angle + spread) * length }
  ];
}

function wrapMarkupThumbnailText(value: unknown, maxWidth: number, fontSize: number) {
  const maxChars = Math.max(1, Math.floor(maxWidth / Math.max(1, fontSize * 0.58)));
  const output: string[] = [];
  String(value ?? "").replace(/\r/g, "").split("\n").forEach((sourceLine) => {
    const words = sourceLine.split(/\s+/).filter(Boolean);
    if (!words.length) {
      output.push(" ");
      return;
    }
    let line = "";
    words.forEach((word) => {
      const next = line ? `${line} ${word}` : word;
      if (line && next.length > maxChars) {
        output.push(line);
        line = word;
      } else {
        line = next;
      }
    });
    output.push(line || " ");
  });
  return output.length ? output : [" "];
}

// Sticker glyphs, white on a disc of the sticker's colour; keep in step with MARKUP_STICKERS in
// public/libraries/markup/firstmate-markup.js.
const MARKUP_STICKER_GLYPHS: Record<string, { color: string; d: string; fill?: boolean }> = {
  check: { color: "#16a34a", d: "M6.8 12.4l3.4 3.4 7-7.4" },
  x: { color: "#dc2626", d: "M8 8l8 8M16 8l-8 8" },
  warning: { color: "#f59e0b", d: "M12 6.6v6.8M12 17.3v.2" },
  up: { color: "#2563eb", d: "M12 17.6V6.8M7.2 11.4L12 6.6l4.8 4.8" },
  damage: { color: "#b42318", d: "M13.6 5.6l-3.4 5.2 3.6 1.4-3.8 6.2" },
  star: { color: "#eab308", d: "M12 5.6l1.95 4.1 4.45.55-3.27 3.08.86 4.42L12 15.6l-3.99 2.15.86-4.42L5.6 10.25l4.45-.55z", fill: true }
};

function markupThumbnailSvg(data: JsonObject, width: number, height: number) {
  const items = Array.isArray(data.items) ? data.items.map((entry) => asObject(entry)) : [];
  if (!items.length) return "";
  const strokeScale = Math.max(1, Math.sqrt(width * height) / 100);
  const elements: string[] = [];
  items.forEach((item) => {
    const color = markupColor(item.color);
    if (item.type === "stroke") {
      const points = Array.isArray(item.points) ? item.points.map((entry) => asObject(entry)) : [];
      if (!points.length) return;
      const pathData = points.map((point, index) => `${index ? "L" : "M"}${(markupUnit(point.x) * width).toFixed(2)} ${(markupUnit(point.y) * height).toFixed(2)}`).join(" ");
      const strokeWidth = Math.max(1, markupNumber(item.size, 2.2) * strokeScale);
      elements.push(`<path d="${pathData}" fill="none" stroke="${markupXml(color)}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>`);
      return;
    }
    if (item.type === "arrow") {
      const strokeWidth = Math.max(1, markupNumber(item.size, 2.8) * strokeScale);
      markupArrowParts(item).forEach((part) => {
        elements.push(`<line x1="${(part.x1 * width).toFixed(2)}" y1="${(part.y1 * height).toFixed(2)}" x2="${(part.x2 * width).toFixed(2)}" y2="${(part.y2 * height).toFixed(2)}" stroke="${markupXml(color)}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linecap="round"/>`);
      });
      return;
    }
    if (item.type === "rect" || item.type === "ellipse") {
      const strokeWidth = Math.max(1, markupNumber(item.size, 2.2) * strokeScale);
      const left = Math.min(markupUnit(item.x1), markupUnit(item.x2)) * width;
      const top = Math.min(markupUnit(item.y1), markupUnit(item.y2)) * height;
      const boxWidth = Math.abs(markupUnit(item.x2) - markupUnit(item.x1)) * width;
      const boxHeight = Math.abs(markupUnit(item.y2) - markupUnit(item.y1)) * height;
      const stroke = `fill="none" stroke="${markupXml(color)}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linejoin="round"`;
      elements.push(item.type === "rect"
        ? `<rect x="${left.toFixed(2)}" y="${top.toFixed(2)}" width="${boxWidth.toFixed(2)}" height="${boxHeight.toFixed(2)}" ${stroke}/>`
        : `<ellipse cx="${(left + boxWidth / 2).toFixed(2)}" cy="${(top + boxHeight / 2).toFixed(2)}" rx="${(boxWidth / 2).toFixed(2)}" ry="${(boxHeight / 2).toFixed(2)}" ${stroke}/>`);
      return;
    }
    if (item.type === "polyline") {
      const points = Array.isArray(item.points) ? item.points.map((entry) => asObject(entry)) : [];
      if (points.length < 2) return;
      const pathData = points.map((point, index) => `${index ? "L" : "M"}${(markupUnit(point.x) * width).toFixed(2)} ${(markupUnit(point.y) * height).toFixed(2)}`).join(" ");
      const strokeWidth = Math.max(1, markupNumber(item.size, 2.2) * strokeScale);
      elements.push(`<path d="${pathData}" fill="none" stroke="${markupXml(color)}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>`);
      return;
    }
    if (item.type === "sticker") {
      // The same disc and glyph the markup layer draws (FirstMateMarkup MARKUP_STICKERS), in a 24-unit box.
      const glyph = (MARKUP_STICKER_GLYPHS[String(item.sticker || "")] || MARKUP_STICKER_GLYPHS.check)!;
      const boxWidth = markupNumber(item.width, 0.12) * width;
      const boxHeight = markupNumber(item.height, 0.12) * height;
      const size = Math.max(4, Math.min(boxWidth, boxHeight));
      const left = markupUnit(item.x) * width + (boxWidth - size) / 2;
      const top = markupUnit(item.y) * height + (boxHeight - size) / 2;
      const glyphPaint = glyph.fill ? `fill="#fff" stroke="none"` : `fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"`;
      elements.push(`<g transform="translate(${left.toFixed(2)} ${top.toFixed(2)}) scale(${(size / 24).toFixed(4)})"><circle cx="12" cy="12" r="11" fill="${markupXml(markupColor(item.color, glyph.color))}" stroke="#fff" stroke-width="1.4"/><path d="${glyph.d}" ${glyphPaint}/></g>`);
      return;
    }
    if (item.type !== "text") return;
    const x = markupUnit(item.x) * width;
    const y = markupUnit(item.y) * height;
    const boxWidth = Math.max(1, markupNumber(item.width, 0.24) * width);
    const boxHeight = Math.max(1, markupNumber(item.height, 0.07) * height);
    const explicitLines = String(item.text ?? "").split("\n").length || 1;
    const fontSize = Math.max(8, (boxHeight - 8) / Math.max(1, explicitLines * 1.14));
    const lines = wrapMarkupThumbnailText(item.text, Math.max(20, boxWidth - 10), fontSize);
    elements.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${boxWidth.toFixed(2)}" height="${boxHeight.toFixed(2)}" rx="${Math.max(1, fontSize * 0.18).toFixed(2)}" fill="white" fill-opacity="0.72"/>`);
    const tspans = lines.map((line, index) => `<tspan x="${(x + 5).toFixed(2)}" y="${(y + 4 + index * fontSize * 1.14).toFixed(2)}">${markupXml(line)}</tspan>`).join("");
    elements.push(`<text fill="${markupXml(color)}" font-family="Arial, sans-serif" font-size="${fontSize.toFixed(2)}" font-weight="700" dominant-baseline="text-before-edge">${tspans}</text>`);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${elements.join("")}</svg>`;
}

function contentTypeForFormat(format: string) {
  if (format === "jpeg") return "image/jpeg";
  if (format === "png") return "image/png";
  return "image/webp";
}

function extensionForFormat(format: string) {
  if (format === "jpeg") return "jpg";
  if (format === "png") return "png";
  return "webp";
}

function numberInRange(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function stringChoice<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const normalized = String(value ?? "").trim().toLowerCase();
  return allowed.includes(normalized as T) ? normalized as T : fallback;
}

function normalizeProcessingSettings(thumbnails: unknown, compression: unknown): MediaProcessingSettings {
  const thumbnailInput = thumbnails === false ? { enabled: false } : asObject(thumbnails);
  const compressionInput = compression === false ? { enabled: false } : asObject(compression);
  const rawSizes = Array.isArray(thumbnailInput.sizes) ? thumbnailInput.sizes : [160, 320, 640];
  const sizes = [...new Set(rawSizes.map((size) => numberInRange(size, 0, 32, 2400)).filter(Boolean))]
    .sort((a, b) => a - b);
  return {
    thumbnails: {
      enabled: thumbnailInput.enabled !== false,
      sizes: sizes.length ? sizes : [160, 320, 640],
      quality: mediaQuality(thumbnailInput.quality, 78, 35, 95),
      format: stringChoice(thumbnailInput.format, ["webp", "jpeg", "png"] as const, "webp"),
      largeOnly: thumbnailInput.large_only !== false && thumbnailInput.largeOnly !== false,
      largeThreshold: numberInRange(thumbnailInput.large_threshold ?? thumbnailInput.largeThreshold, 1024, 128, 8000)
    },
    compression: {
      enabled: compressionInput.enabled !== false,
      maxWidth: numberInRange(compressionInput.max_width ?? compressionInput.maxWidth, 2400, 320, 12000),
      quality: mediaQuality(compressionInput.quality, 82, 35, 98),
      format: stringChoice(compressionInput.format, ["webp", "jpeg", "png"] as const, "webp"),
      variant: String(compressionInput.variant || "").trim()
        ? sanitizeId(String(compressionInput.variant), "variant")
        : ""
    }
  };
}

function normalizeEmail(value: unknown) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw badRequest("invalid_email", "A valid email address is required.");
  }
  return email;
}

async function pathExists(filePath: string) {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    return false;
  }
}

const documentMutationTails = new Map<string, Promise<void>>();

async function withDocumentMutationLock<T>(filePath: string, work: () => Promise<T>) {
  const previous = documentMutationTails.get(filePath) || Promise.resolve();
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => gate);
  documentMutationTails.set(filePath, tail);
  await previous.catch(() => undefined);
  try {
    return await work();
  } finally {
    release();
    if (documentMutationTails.get(filePath) === tail) documentMutationTails.delete(filePath);
  }
}

async function writeFileAtomic(filePath: string, content: string) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(tempPath, content);
    // Windows: rename-over-existing races with concurrent readers/writers of
    // the same record (e.g. parallel requests touching one session file) and
    // surfaces as EPERM/EACCES. Retry over the existing record, never remove
    // it first: removing it let a concurrent read find no record at all, which
    // signed local browsers out at random (a session read during signup).
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        await rename(tempPath, filePath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== "win32" || !["EPERM", "EEXIST", "EACCES"].includes(String(code))) throw error;
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, Math.min(10 * (attempt + 1), 100)));
      }
    }
    throw lastError;
  } finally {
    await rm(tempPath, { force: true });
  }
}

export async function withIdentityRegistrationLock<T>(emailValue: string, operation: () => Promise<T>): Promise<T> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).withIdentityRegistrationLock(emailValue, operation);
  const email = normalizeEmail(emailValue);
  return await withFileLock(path.join(registrationLockRoot(), `${hashId(email)}.lock`), operation);
}

export async function writeJsonAtomic(filePath: string, value: unknown) {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function atomicWriteInFlight(filePath: string) {
  const prefix = `.${path.basename(filePath)}.`;
  try {
    return (await readdir(path.dirname(filePath))).some((name) => name.startsWith(prefix) && name.endsWith(".tmp"));
  } catch {
    return false;
  }
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  // Windows only: writeFileAtomic may briefly remove a record while a
  // rename-over-existing is retried, so a concurrent read sees a transient
  // ENOENT/EPERM. While that write is in flight (its temp file exists),
  // re-read a few times before reporting the record missing.
  const attempts = process.platform === "win32" ? 6 : 1;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return JSON.parse(await readFile(filePath, "utf8")) as T;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt < attempts - 1 && (["EPERM", "EBUSY", "EACCES"].includes(String(code))
        || (code === "ENOENT" && await atomicWriteInFlight(filePath)))) {
        await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
        continue;
      }
      if (code === "ENOENT") {
        throw notFound("not_found", "The requested platform record was not found.");
      }
      throw error;
    }
  }
}

function identityPath(identityId: string) {
  return path.join(identitiesRoot(), `${sanitizeId(identityId, "identity_id")}.json`);
}

function sessionPath(sessionId: string) {
  return path.join(sessionsRoot(), `${hashId(sessionId)}.json`);
}

function accountDevicePath(deviceId: string) {
  return path.join(accountDevicesRoot(), `${hashId(deviceId)}.json`);
}

function emailIndexPath(email: string) {
  return path.join(emailIndexRoot(), `${hashId(normalizeEmail(email))}.json`);
}

function orgDir(orgId: string) {
  return path.join(organizationsRoot(), sanitizeId(orgId, "organization_id"));
}

function orgManifestPath(orgId: string) {
  return path.join(orgDir(orgId), "manifest.json");
}

function collectionDir(orgId: string, collection: PlatformCollection) {
  return path.join(orgDir(orgId), collection);
}

function documentPath(orgId: string, collection: PlatformCollection, documentId: string) {
  return path.join(collectionDir(orgId, collection), `${sanitizeId(documentId, "document_id")}.json`);
}

function globalPath(orgId: string) {
  return path.join(orgDir(orgId), "global.json");
}

function mediaDir(orgId: string, mediaId: string) {
  return path.join(orgDir(orgId), "media", sanitizeId(mediaId, "media_id"));
}

function mediaMetadataPath(orgId: string, mediaId: string) {
  return path.join(mediaDir(orgId, mediaId), "metadata.json");
}

function mediaMarkupPath(orgId: string, mediaId: string, layerId: string) {
  return path.join(mediaDir(orgId, mediaId), "markup", `${sanitizeId(layerId, "markup_layer_id")}.json`);
}

function branchDataDir(orgId: string, branchId: string) {
  return path.join(orgDir(orgId), "branch_data", sanitizeId(branchId, "branch_id"));
}

function branchModulePath(orgId: string, branchId: string, moduleId: string) {
  return path.join(branchDataDir(orgId, branchId), `${sanitizeId(moduleId, "module_id")}.json`);
}

function branchModuleReferencePath(branchId: string, moduleId: string) {
  return `branch_data/${sanitizeId(branchId, "branch_id")}/${sanitizeId(moduleId, "module_id")}.json`;
}

function nowIso() {
  return new Date().toISOString();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Every document collection, for code that must look through all of them (a contact or project merge). */
export const PLATFORM_DOCUMENT_COLLECTIONS: readonly string[] = Object.freeze([...COLLECTIONS]);

function assertCollection(value: string): PlatformCollection {
  if (COLLECTIONS.includes(value as PlatformCollection)) return value as PlatformCollection;
  throw badRequest("invalid_collection", "Collection must be one of the registered platform collections.");
}

function deriveBranchModuleSummary(moduleId: string, data: JsonObject) {
  if (moduleId === "pricebook") {
    const items = Array.isArray(data.items) ? data.items : [];
    const categories = new Set(
      items
        .map((item) => asObject(item).category)
        .filter((category) => typeof category === "string" && category)
    );
    return { item_count: items.length, category_count: categories.size };
  }

  if (moduleId === "presentation_style") {
    const pages = Array.isArray(data.marketing_pages) ? data.marketing_pages : [];
    return {
      default_theme: String(data.default_theme || "margin"),
      marketing_page_count: pages.length
    };
  }

  return {};
}

export async function ensurePlatformStorage() {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).ensurePostgresPlatformStorage();
  await mkdir(organizationsRoot(), { recursive: true });
  await mkdir(identitiesRoot(), { recursive: true });
  await mkdir(sessionsRoot(), { recursive: true });
  await mkdir(accountDevicesRoot(), { recursive: true });
  await mkdir(emailIndexRoot(), { recursive: true });
}

/**
 * A browser-owned account bundle. The opaque device id is the only value placed
 * in a cookie; the referenced session ids remain server-side.
 */
export async function createAccountDevice(input: JsonObject = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).createAccountDevice(input);
  await ensurePlatformStorage();
  const now = nowIso();
  const deviceId = randomBytes(32).toString("base64url");
  const record = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id_hash: hashId(deviceId),
    created_at: now,
    updated_at: now,
    last_seen_at: now,
    accounts: Array.isArray(input.accounts) ? input.accounts : [],
    metadata: asObject(input.metadata)
  };
  await writeJsonAtomic(accountDevicePath(deviceId), record);
  return { deviceId, record };
}

export async function readAccountDevice(deviceId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readAccountDevice(deviceId);
  await ensurePlatformStorage();
  return await readJsonFile<JsonObject>(accountDevicePath(deviceId));
}

export async function saveAccountDevice(deviceId: string, input: JsonObject) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).saveAccountDevice(deviceId, input);
  await ensurePlatformStorage();
  const existing = await readAccountDevice(deviceId).catch(() => null);
  if (!existing) throw notFound("account_device_not_found", "The remembered account device was not found.");
  const now = nowIso();
  const next = {
    ...existing,
    ...input,
    id_hash: hashId(deviceId),
    created_at: String(existing.created_at || now),
    updated_at: now,
    last_seen_at: now,
    accounts: Array.isArray(input.accounts) ? input.accounts : (Array.isArray(existing.accounts) ? existing.accounts : []),
    metadata: { ...asObject(existing.metadata), ...asObject(input.metadata) }
  };
  await writeJsonAtomic(accountDevicePath(deviceId), next);
  return next;
}

export async function deleteAccountDevice(deviceId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).deleteAccountDevice(deviceId);
  await ensurePlatformStorage();
  await rm(accountDevicePath(deviceId), { force: true });
}

export async function createAuthSession(input: JsonObject = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).createAuthSession(input);
  await ensurePlatformStorage();
  const now = nowIso();
  const sessionId = randomBytes(32).toString("base64url");
  const ttlSeconds = Math.max(60, Number(input.ttl_seconds ?? env.platformSessionTtlSeconds));
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const session = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id_hash: hashId(sessionId),
    identity_id: sanitizeId(String(input.identity_id || ""), "identity_id"),
    organization_id: sanitizeId(String(input.organization_id || ""), "organization_id"),
    user_id: sanitizeId(String(input.user_id || ""), "user_id"),
    role: String(input.role || "member"),
    permissions_snapshot: asObject(input.permissions_snapshot),
    branch_id: String(input.branch_id || "default"),
    csrf_token: String(input.csrf_token || randomBytes(24).toString("base64url")),
    created_at: now,
    updated_at: now,
    last_seen_at: now,
    expires_at: expiresAt,
    revoked_at: null,
    metadata: asObject(input.metadata)
  };
  await writeJsonAtomic(sessionPath(sessionId), session);
  return { sessionId, session };
}

export async function readAuthSession(sessionId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readAuthSession(sessionId);
  await ensurePlatformStorage();
  const session = await readJsonFile<JsonObject>(sessionPath(sessionId));
  if (session.revoked_at) {
    throw notFound("session_revoked", "The platform session has been revoked.");
  }
  const expiresAt = Date.parse(String(session.expires_at || ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await deleteAuthSession(sessionId);
    throw notFound("session_expired", "The platform session has expired.");
  }
  return session;
}

export async function touchAuthSession(sessionId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).touchAuthSession(sessionId);
  const session = await readAuthSession(sessionId);
  const next = {
    ...session,
    updated_at: nowIso(),
    last_seen_at: nowIso()
  };
  await writeJsonAtomic(sessionPath(sessionId), next);
  return next;
}

export async function rotateAuthSessionCsrf(sessionId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).rotateAuthSessionCsrf(sessionId);
  const session = await readAuthSession(sessionId);
  const next = {
    ...session,
    csrf_token: randomBytes(24).toString("base64url"),
    updated_at: nowIso(),
    last_seen_at: nowIso()
  };
  await writeJsonAtomic(sessionPath(sessionId), next);
  return next;
}

export async function deleteAuthSession(sessionId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).deleteAuthSession(sessionId);
  await ensurePlatformStorage();
  await rm(sessionPath(sessionId), { force: true });
}

/** Consume a phone sign-in ticket once, including across web workers. */
export async function consumeMobileAuthSession(sessionId: string, challenge: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).consumeMobileAuthSession(sessionId, challenge);
  return withFileLock(sessionPath(sessionId) + ".consume-lock", async () => {
    const session = await readAuthSession(sessionId);
    if (asObject(session.metadata).mobile_pkce !== challenge) throw notFound("handoff_invalid", "This app sign-in has expired or is invalid.");
    await deleteAuthSession(sessionId);
    return session;
  });
}

export async function deleteIdentitySessions(identityId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).deleteIdentitySessions(identityId);
  await ensurePlatformStorage();
  const normalizedIdentityId = sanitizeId(identityId, "identity_id");
  const entries = await readdir(sessionsRoot(), { withFileTypes: true });
  let deleted = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filePath = path.join(sessionsRoot(), entry.name);
    const session = await readJsonFile<JsonObject>(filePath).catch(() => null);
    if (String(session?.identity_id || "") !== normalizedIdentityId) continue;
    await rm(filePath, { force: true });
    deleted += 1;
  }
  return deleted;
}

export async function createIdentity(input: JsonObject = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).createIdentity(input);
  await ensurePlatformStorage();
  const email = normalizeEmail(input.email);
  const id = input.id ? sanitizeId(String(input.id), "identity_id") : `identity_${hashId(email).slice(0, 16)}`;
  const filePath = identityPath(id);
  const indexPath = emailIndexPath(email);
  if (await pathExists(indexPath)) throw conflict("identity_email_exists", `Identity for '${email}' already exists.`);
  if (await pathExists(filePath)) throw conflict("identity_exists", `Identity '${id}' already exists.`);
  const requestedPhone = String(input.phone ?? "").trim();
  const phoneNormalized = requestedPhone ? normalizeIdentityPhone(requestedPhone) : "";
  if (requestedPhone && !phoneNormalized) throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
  const phone = formatIdentityPhone(requestedPhone);
  if (phoneNormalized) await assertIdentityPhoneAvailable(phoneNormalized);
  const now = nowIso();
  const identity = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id,
    email,
    email_normalized: email,
    password_hash: String(input.password_hash ?? ""),
    password_algo: String(input.password_algo ?? "php-password-hash"),
    name: String(input.name ?? ""),
    phone,
    phone_normalized: phoneNormalized,
    status: String(input.status ?? "active"),
    memberships: Array.isArray(input.memberships) ? input.memberships : [],
    metadata: asObject(input.metadata),
    revision: 1,
    created_at: String(input.created_at ?? now),
    updated_at: now,
    last_login_at: input.last_login_at ? String(input.last_login_at) : null
  };
  try {
    await writeJsonExclusive(filePath, identity);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw conflict("identity_exists", `Identity '${id}' already exists.`);
    }
    throw error;
  }
  try {
    await writeJsonExclusive(indexPath, {
      schema_version: PLATFORM_SCHEMA_VERSION,
      email,
      identity_id: id,
      created_at: now,
      updated_at: now
    });
  } catch (error) {
    await rm(filePath, { force: true });
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw conflict("identity_email_exists", `Identity for '${email}' already exists.`);
    }
    throw error;
  }
  return identity;
}

export async function readIdentity(identityId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readIdentity(identityId);
  await ensurePlatformStorage();
  return await readJsonFile<JsonObject>(identityPath(identityId));
}

export async function findIdentityByEmail(emailValue: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).findIdentityByEmail(emailValue);
  await ensurePlatformStorage();
  const email = normalizeEmail(emailValue);
  const index = await readJsonFile<JsonObject>(emailIndexPath(email));
  return await readIdentity(String(index.identity_id ?? ""));
}

export async function identityEmailExists(emailValue: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).identityEmailExists(emailValue);
  await ensurePlatformStorage();
  const email = normalizeEmail(emailValue);
  const identityId = `identity_${hashId(email).slice(0, 16)}`;
  return await pathExists(emailIndexPath(email)) || await pathExists(identityPath(identityId));
}

export async function deleteIdentity(identityId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).deleteIdentity(identityId);
  await ensurePlatformStorage();
  const identity = await readIdentity(identityId).catch(() => null);
  if (identity) {
    const email = normalizeEmail(identity.email);
    const indexPath = emailIndexPath(email);
    const index = await readJsonFile<JsonObject>(indexPath).catch(() => null);
    if (String(index?.identity_id || "") === String(identity.id || identityId)) {
      await rm(indexPath, { force: true });
    }
  }
  await rm(identityPath(identityId), { force: true });
}

export async function listIdentitiesByPhone(phoneValue: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listIdentitiesByPhone(phoneValue);
  await ensurePlatformStorage();
  const phone = normalizeIdentityPhone(phoneValue);
  if (!phone) throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
  const entries = await readdir(identitiesRoot(), { withFileTypes: true });
  const matches: JsonObject[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const identity = await readJsonFile<JsonObject>(path.join(identitiesRoot(), entry.name));
    if (normalizeIdentityPhone(identity.phone_normalized || identity.phone) === phone) matches.push(identity);
  }
  return matches;
}

export async function findIdentityByPhone(phoneValue: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).findIdentityByPhone(phoneValue);
  const matches = await listIdentitiesByPhone(phoneValue);
  if (!matches.length) throw notFound("identity_phone_not_found", "No account was found for that phone number.");
  if (matches.length > 1) {
    throw conflict(
      "identity_phone_ambiguous",
      "This phone number is connected to multiple accounts. Sign in with email or contact support."
    );
  }
  return matches[0] as JsonObject;
}

export async function findIdentityByIdentifier(identifierValue: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).findIdentityByIdentifier(identifierValue);
  const identifier = String(identifierValue || "").trim();
  if (!identifier) throw badRequest("missing_login_identifier", "Enter an email address or phone number.");
  return identifierLooksLikeEmail(identifier)
    ? await findIdentityByEmail(identifier)
    : await findIdentityByPhone(identifier);
}

async function assertIdentityPhoneAvailable(phoneValue: string, excludeIdentityId = "") {
  const matches = await listIdentitiesByPhone(phoneValue);
  const conflictMatch = matches.find((identity) => String(identity.id || "") !== excludeIdentityId);
  if (conflictMatch) {
    throw conflict("identity_phone_exists", "That phone number is already connected to an account.");
  }
}

async function patchIdentityUnlocked(identityId: string, patch: JsonObject) {
  await ensurePlatformStorage();
  const current = await readIdentity(identityId);
  const expectedRevision = Number(patch.expected_revision ?? 0);
  if (expectedRevision && expectedRevision !== Number(current.revision ?? 0)) {
    throw conflict("revision_conflict", "Identity revision does not match.");
  }
  const currentEmail = normalizeEmail(current.email);
  const requestedEmail = Object.prototype.hasOwnProperty.call(patch, "email") ? normalizeEmail(patch.email) : currentEmail;
  if (requestedEmail !== currentEmail) {
    const nextIndexPath = emailIndexPath(requestedEmail);
    if (await pathExists(nextIndexPath)) throw conflict("identity_email_exists", `Identity for '${requestedEmail}' already exists.`);
  }
  const phoneWasPatched = Object.prototype.hasOwnProperty.call(patch, "phone");
  let requestedPhone = String(current.phone ?? "");
  let requestedPhoneNormalized = String(current.phone_normalized ?? "");
  if (phoneWasPatched) {
    const rawRequestedPhone = String(patch.phone ?? "").trim();
    requestedPhoneNormalized = rawRequestedPhone ? normalizeIdentityPhone(rawRequestedPhone) : "";
    if (rawRequestedPhone && !requestedPhoneNormalized) {
      throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
    }
    requestedPhone = formatIdentityPhone(rawRequestedPhone);
    if (requestedPhoneNormalized) {
      await assertIdentityPhoneAvailable(requestedPhoneNormalized, String(current.id || identityId));
    }
  }
  const next = {
    ...current,
    ...asObject(patch),
    id: current.id,
    email: requestedEmail,
    email_normalized: requestedEmail,
    ...(phoneWasPatched ? { phone: requestedPhone, phone_normalized: requestedPhoneNormalized } : {}),
    schema_version: current.schema_version ?? PLATFORM_SCHEMA_VERSION,
    metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) },
    revision: Number(current.revision ?? 0) + 1,
    updated_at: nowIso()
  };
  delete (next as JsonObject).expected_revision;
  await writeJsonAtomic(identityPath(identityId), next);
  if (requestedEmail !== currentEmail) {
    const now = nowIso();
    await rm(emailIndexPath(currentEmail), { force: true });
    await writeJsonAtomic(emailIndexPath(requestedEmail), {
      schema_version: PLATFORM_SCHEMA_VERSION,
      email: requestedEmail,
      identity_id: current.id,
      created_at: now,
      updated_at: now
    });
  }
  return next;
}

export async function patchIdentity(identityId: string, patch: JsonObject) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).patchIdentity(identityId, patch);
  const normalizedIdentityId = sanitizeId(identityId, "identity_id");
  return await withFileLock(
    path.join(identityLockRoot(), `${normalizedIdentityId}.lock`),
    async () => await patchIdentityUnlocked(normalizedIdentityId, patch)
  );
}

export async function listIdentityMemberships(identityId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listIdentityMemberships(identityId);
  const identity = await readIdentity(identityId);
  const configured = Array.isArray(identity.memberships) ? identity.memberships : [];
  const memberships = [];
  for (const entry of configured) {
    const membership = asObject(entry);
    const orgId = String(membership.organization_id ?? "");
    const userId = String(membership.user_id ?? "");
    if (!orgId || !userId) continue;
    try {
      memberships.push({
        organization: await readOrganization(orgId),
        user: await readDocument(orgId, "users", userId)
      });
    } catch (error) {
      // Keep login resilient if a stale membership points at a removed org/user.
    }
  }
  return memberships;
}

export async function addIdentityMembership(identityId: string, orgId: string, userId: string, role = "member") {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).addIdentityMembership(identityId, orgId, userId, role);
  const normalizedIdentityId = sanitizeId(identityId, "identity_id");
  return await withFileLock(path.join(identityLockRoot(), `${normalizedIdentityId}.lock`), async () => {
    const identity = await readIdentity(normalizedIdentityId);
    const memberships = Array.isArray(identity.memberships) ? [...identity.memberships] : [];
    const normalizedOrgId = sanitizeId(orgId, "organization_id");
    const normalizedUserId = sanitizeId(userId, "user_id");
    const exists = memberships.some((entry) => {
      const item = asObject(entry);
      return String(item.organization_id ?? "") === normalizedOrgId && String(item.user_id ?? "") === normalizedUserId;
    });
    if (!exists) {
      memberships.push({
        organization_id: normalizedOrgId,
        user_id: normalizedUserId,
        role,
        status: "active",
        added_at: nowIso()
      });
    }
    return await patchIdentityUnlocked(normalizedIdentityId, { memberships });
  });
}

/** Makes an organization; the signup journey records its starting flags (docs/architecture/signup-journey.md). */
export async function createOrganization(input: JsonObject = {}) {
  const organization = await createOrganizationRecord(input);
  await recordJourney((journey) => journey.recordOrganizationCreated(String(asObject(organization).id), input.global, input.metadata));
  return organization;
}

async function createOrganizationRecord(input: JsonObject = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).createOrganization(input);
  await ensurePlatformStorage();
  const id = input.id ? sanitizeId(String(input.id), "organization_id") : generateId("org");
  const filePath = orgManifestPath(id);
  if (await pathExists(filePath)) throw conflict("organization_exists", `Organization '${id}' already exists.`);
  const now = nowIso();
  const organization = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id,
    name: String(input.name ?? "Untitled Organization"),
    status: String(input.status ?? "active"),
    metadata: asObject(input.metadata),
    revision: 1,
    created_at: now,
    updated_at: now
  };
  await mkdir(orgDir(id), { recursive: true });
  for (const collection of COLLECTIONS) await mkdir(collectionDir(id, collection), { recursive: true });
  await writeJsonAtomic(filePath, organization);
  await writeJsonAtomic(globalPath(id), {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id: "global",
    organization_id: id,
    collection: "global",
    data: asObject(input.global),
    metadata: {},
    revision: 1,
    created_at: now,
    updated_at: now
  });
  // Dynamic import: work/engine imports this module, so a static import would
  // be a cycle. Never let event emission break organization creation.
  try {
    const { emitWorkEvent } = await import("../work/engine.js");
    await emitWorkEvent({
      organization_id: id,
      type: "organization.created",
      idempotency_key: `organization.created:${id}`,
      payload: { organization_id: id, name: organization.name }
    });
  } catch {
    // Event emission must not abort organization creation.
  }
  return organization;
}

export async function deleteOrganization(orgId: string) {
  forgetSnapshotReads();
  try { return await deleteOrganizationUnsnapshotted(orgId); } finally { forgetSnapshotReads(); }
}
async function deleteOrganizationUnsnapshotted(orgId: string) {
  // Session replay keeps its own store; its organization data goes with the organization.
  await (await import("../session-replay/storage.js")).deleteReplayOrganization(orgId);
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).deleteOrganization(orgId);
  await ensurePlatformStorage();
  await rm(orgDir(orgId), { recursive: true, force: true });
}

/** Up to `limit` organizations whose name or id contains `query` (case-insensitive), by name. */
export async function searchOrganizations(query: string, limit: number) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).searchOrganizations(query, limit);
  const needle = query.toLowerCase();
  return (await listOrganizations())
    .filter((org) => String(org.id ?? "").toLowerCase().includes(needle) || String(org.name ?? "").toLowerCase().includes(needle))
    .slice(0, limit);
}

/** Up to `limit` identities whose email, name or id contains `query` (case-insensitive), by email. */
export async function searchIdentities(query: string, limit: number) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).searchIdentities(query, limit);
  await ensurePlatformStorage();
  const needle = query.toLowerCase();
  const found: JsonObject[] = [];
  const entries = await readdir(identitiesRoot(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const identity = await readJsonFile<JsonObject>(path.join(identitiesRoot(), entry.name)).catch(() => null);
    if (!identity) continue;
    if ([identity.email, identity.name, identity.id].some((value) => String(value ?? "").toLowerCase().includes(needle))) found.push(identity);
  }
  return found.sort((a, b) => String(a.email ?? "").localeCompare(String(b.email ?? ""))).slice(0, limit);
}

export async function listOrganizations() {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listOrganizations();
  await ensurePlatformStorage();
  const entries = await readdir(organizationsRoot(), { withFileTypes: true });
  const organizations = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      organizations.push(await readJsonFile<JsonObject>(orgManifestPath(entry.name)));
    } catch (error) {
      // Ignore incomplete directories so one damaged org does not hide every org.
    }
  }
  return organizations.sort((a, b) => String(a.name ?? a.id).localeCompare(String(b.name ?? b.id)));
}

/**
 * Company data read through the per-process cache (platform/company-cache.ts),
 * keyed by the organization id as stored. Only reads of tables and rows the
 * company version triggers cover may go through here.
 */
function companyRead<T>(orgId: string, kind: string, key: string, load: () => Promise<T>): Promise<T> {
  return companyCached(orgId, kind, key, load);
}
const isCompanyCollection = (collection: string) => (COMPANY_DOCUMENT_COLLECTIONS as readonly string[]).includes(collection);

export async function readOrganization(orgId: string) {
  if (isFirstMeasurePostgresEnabled()) return companyRead(orgId, "organization", "", async () => (await postgresStorage()).readOrganization(orgId));
  return await readJsonFile<JsonObject>(orgManifestPath(orgId));
}

/** Several organizations, one entry per id in order, null where it cannot be read (one round trip on PostgreSQL). */
export async function readOrganizations(orgIds: string[]): Promise<Array<JsonObject | null>> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readOrganizations(orgIds);
  return Promise.all(orgIds.map((orgId) => readOrganization(orgId).catch(() => null)));
}

export async function patchOrganization(orgId: string, patch: JsonObject) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).patchOrganization(orgId, patch);
  const current = await readOrganization(orgId);
  const expectedRevision = Number(patch.expected_revision ?? 0);
  if (expectedRevision && expectedRevision !== Number(current.revision ?? 0)) {
    throw conflict("revision_conflict", "Organization revision does not match.");
  }
  const next = {
    ...current,
    ...asObject(patch),
    id: current.id,
    schema_version: current.schema_version ?? PLATFORM_SCHEMA_VERSION,
    metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) },
    revision: Number(current.revision ?? 0) + 1,
    updated_at: nowIso()
  };
  delete (next as JsonObject).expected_revision;
  await writeJsonAtomic(orgManifestPath(orgId), next);
  return next;
}

export async function listDocuments(orgId: string, collectionValue: string) {
  if (isFirstMeasurePostgresEnabled()) {
    const load = async () => (await postgresStorage()).listDocuments(orgId, collectionValue) as Promise<StoredDocument[]>;
    // Branches only: other company collections can be large and are read through narrower calls.
    return collectionValue === "branch" ? companyRead(orgId, "documents", collectionValue, load) : load();
  }
  const collection = assertCollection(collectionValue);
  await readOrganization(orgId);
  await mkdir(collectionDir(orgId, collection), { recursive: true });
  const directory = collectionDir(orgId, collection);
  const entries = await readdir(directory, { withFileTypes: true });
  const fileEntries = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
  const documents = await mapWithConcurrency(fileEntries, 32, (entry) => (
    readJsonFile<StoredDocument>(path.join(directory, entry.name))
  ));
  // A project's contacts are the contact service's projection; reads return them as stored.
  return documents
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

// ---------------------------------------------------------------------------
// Lookups: records found by a key that does not name their organization (lookup_keys.ts). On PostgreSQL the rows are
// the platform_lookups table; on local files, one small file per key.
// ---------------------------------------------------------------------------

function lookupFilePath(entry: LookupKey) {
  return path.join(storageRoot(), "lookups", entry.kind.replace(/[^a-z0-9_]/g, "_"), `${createHash("sha256").update(entry.key).digest("hex")}.json`);
}
async function readFileLookups(entry: LookupKey) {
  const file = lookupFilePath(entry);
  if (!(await pathExists(file))) return [] as LookupRow[];
  return (await readJsonFile<LookupRow[]>(file)).filter((row) => row.kind === entry.kind && row.key === entry.key);
}
async function writeFileLookups(orgId: string, collection: string, recordId: string, before: LookupKey[], after: LookupKey[]) {
  const mine = (row: LookupRow) => row.orgId === orgId && row.collection === collection && row.recordId === recordId;
  const change = async (entry: LookupKey, keep: boolean) => {
    const file = lookupFilePath(entry);
    await withDocumentMutationLock(file, async () => {
      const rows = await readFileLookups(entry);
      if (rows.some(mine) === keep) return;
      await mkdir(path.dirname(file), { recursive: true });
      await writeJsonAtomic(file, keep ? [...rows, { ...entry, orgId, collection, recordId }] : rows.filter((row) => !mine(row)));
    });
  };
  for (const entry of lookupChanges(before, after).removed) await change(entry, false);
  for (const entry of after) await change(entry, true);
}

/**
 * The records filed under any of these keys, in every organization: one indexed read. In listOrganizations order (then
 * by record), which is the order the scans this replaces met them in. Rows of a deleted organization are left out.
 */
export async function findLookups(keys: LookupKey[]): Promise<LookupRow[]> {
  if (!keys.length) return [];
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).findLookups(keys);
  const found: Array<LookupRow & { name: string }> = [];
  for (const entry of keys) {
    for (const row of await readFileLookups(entry)) {
      const organization = await readJsonFile<JsonObject>(orgManifestPath(row.orgId)).catch(() => null);
      if (organization) found.push({ ...row, name: String(organization.name ?? organization.id) });
    }
  }
  return found
    .sort((a, b) => a.name.localeCompare(b.name) || a.orgId.localeCompare(b.orgId) || a.collection.localeCompare(b.collection) || a.recordId.localeCompare(b.recordId))
    .map(({ name: _name, ...row }) => row);
}

/**
 * Writes the lookup rows of records stored before the rows existed: every organization, or one. It adds rows and
 * never removes any, so it can run while the platform is in use and be run again.
 */
export async function backfillLookups(options: { organizationId?: string; batchSize?: number; onBatch?: (progress: { organizations: number; records: number; rows: number }) => void } = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).backfillLookups(options);
  const progress = { organizations: 0, records: 0, rows: 0 };
  const organizations = options.organizationId ? [options.organizationId] : (await listOrganizations()).map((org) => String(asObject(org).id ?? "").trim()).filter(Boolean);
  for (const orgId of organizations) {
    for (const collection of LOOKUP_DOCUMENT_COLLECTIONS) {
      for (const document of await listDocuments(orgId, collection).catch(() => [] as StoredDocument[])) {
        const keys = documentLookupKeys(collection, document);
        await writeFileLookups(orgId, collection, String(document.id), [], keys);
        progress.records += 1; progress.rows += keys.length;
      }
    }
    const branchIds = await readdir(path.join(orgDir(orgId), "branch_data"), { withFileTypes: true }).then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)).catch(() => [] as string[]);
    for (const branchId of branchIds) {
      for (const moduleId of LOOKUP_BRANCH_MODULES) {
        const module = await readBranchModule(orgId, branchId, moduleId).catch(() => null);
        if (!module) continue;
        const keys = branchModuleLookupKeys(moduleId, module);
        await writeFileLookups(orgId, branchModuleLookupCollection(moduleId), branchId, [], keys);
        progress.records += 1; progress.rows += keys.length;
      }
    }
    progress.organizations += 1;
    options.onBatch?.({ ...progress });
  }
  return progress;
}

/** The organizations that have at least one document in the collection, in listOrganizations order. */
export async function listOrganizationIdsWithDocuments(collectionValue: string): Promise<string[]> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listOrganizationIdsWithDocuments(collectionValue);
  const collection = assertCollection(collectionValue);
  const found: string[] = [];
  for (const org of await listOrganizations()) {
    const orgId = String(asObject(org).id ?? "").trim();
    if (!orgId) continue;
    const entries = await readdir(collectionDir(orgId, collection)).catch(() => [] as string[]);
    if (entries.some((name) => name.endsWith(".json"))) found.push(orgId);
  }
  return found;
}

/**
 * A collection's documents in every organization, optionally only those whose `data[field]` equals `value`. For public
 * links that name a record but not its organization (customer portals): Postgres answers in one query instead of two
 * per organization (dev has thousands of organizations; scanning them took about a minute, GP-199).
 */
export async function listDocumentsAcrossOrganizations(collectionValue: string, match?: { field: string; value: string }): Promise<Array<{ orgId: string; document: StoredDocument }>> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listDocumentsAcrossOrganizations(collectionValue, match) as Promise<Array<{ orgId: string; document: StoredDocument }>>;
  const found: Array<{ orgId: string; document: StoredDocument }> = [];
  for (const org of await listOrganizations()) {
    const orgId = String(asObject(org).id ?? "").trim();
    if (!orgId) continue;
    for (const document of await listDocuments(orgId, collectionValue).catch(() => [] as StoredDocument[])) {
      if (match && String(asObject(document.data)[match.field] ?? "").trim() !== match.value) continue;
      found.push({ orgId, document });
    }
  }
  return found;
}

/**
 * The collection's documents with only `id` and the named `data` fields, in listDocuments order. For per-request
 * readers of large collections (auth reads every user of the organization): Postgres sends only those fields.
 */
/**
 * On PostgreSQL, every document id of the collection with its write stamp, newest first (storage_postgres.ts): a
 * reader that keeps documents with their stamps re-reads only those whose stamp changed. Null on local files, where
 * there are no stamps: read the documents.
 */
export async function listDocumentStamps(orgId: string, collectionValue: string): Promise<Array<{ id: string; stamp: string }> | null> {
  if (!isFirstMeasurePostgresEnabled()) return null;
  return (await postgresStorage()).listDocumentStamps(orgId, collectionValue);
}
/** PostgreSQL only: named documents' `id` and named `data` fields, each with its stamp (see listDocumentStamps). */
export async function readDocumentFieldsStamped(orgId: string, collectionValue: string, documentIds: string[], fields: string[]) {
  return (await postgresStorage()).readDocumentFieldsStamped(orgId, collectionValue, documentIds, fields);
}

/** PostgreSQL only: ids and write stamps of several collections in one read; null on file storage. */
export async function listCollectionStamps(orgId: string, collections: PlatformCollection[]): Promise<Array<{ collection: string; id: string; stamp: string }> | null> {
  return isFirstMeasurePostgresEnabled() ? (await postgresStorage()).listCollectionStamps(orgId, collections) : null;
}
/** PostgreSQL only: named whole documents, each with its stamp (see listCollectionStamps). */
export async function readDocumentsStamped(orgId: string, collection: PlatformCollection, documentIds: string[]) {
  return (await postgresStorage()).readDocumentsStamped(orgId, collection, documentIds);
}
/** One project's documents of several collections, in one indexed read on PostgreSQL (PROJECT_INDEXED_COLLECTIONS there). */
export async function listProjectDocuments(orgId: string, projectId: string, collections: PlatformCollection[]): Promise<Array<{ collection: string; document: JsonObject }>> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listProjectDocuments(orgId, projectId, collections as Parameters<Awaited<ReturnType<typeof postgresStorage>>["listProjectDocuments"]>[2]);
  const read = await Promise.all(collections.map(async (collection) => (await listDocuments(orgId, collection))
    .filter((document) => String((document.data as JsonObject)?.project_id ?? (document.metadata as JsonObject | undefined)?.project_id ?? "") === projectId).map((document) => ({ collection, document: document as JsonObject }))));
  return read.flat();
}

export async function listDocumentFields(orgId: string, collectionValue: string, fields: string[]): Promise<Array<{ id: string; data: JsonObject }>> {
  if (isFirstMeasurePostgresEnabled()) {
    const load = async () => (await postgresStorage()).listDocumentFields(orgId, collectionValue, fields) as Promise<Array<{ id: string; data: JsonObject }>>;
    return isCompanyCollection(collectionValue) ? companyRead(orgId, "document_fields", JSON.stringify([collectionValue, fields]), load) : load();
  }
  return (await listDocuments(orgId, collectionValue)).map((document) => ({
    id: document.id,
    data: Object.fromEntries(fields.filter((field) => Object.hasOwn(document.data ?? {}, field)).map((field) => [field, (document.data as JsonObject)[field]]))
  }));
}

/**
 * A read-only pass (a board, a report) that reads the same documents and branch
 * modules many times takes each once: inside `withStorageReadSnapshot`,
 * readDocument and readBranchModule answer a repeated read from the first one
 * (a fresh copy each time, errors included), and documents the pass already
 * listed can be handed in. Any document or branch-module write in the pass
 * forgets everything read so far.
 */
const readSnapshot = new AsyncLocalStorage<Map<string, Promise<unknown>>>();
export function withStorageReadSnapshot<T>(operation: () => Promise<T>) {
  return readSnapshot.run(new Map(), operation);
}
/**
 * Inside a snapshot: documents just listed answer later reads of each of them.
 * They are kept as given (each read still gets its own copy), so the caller must
 * not change them; copying them here cost 150 ms on a board of 588 projects.
 */
export function rememberListedDocuments(orgId: string, collection: string, documents: StoredDocument[]) {
  const memo = readSnapshot.getStore();
  if (!memo) return;
  for (const document of documents) memo.set(snapshotKey("document", orgId, collection, String(document.id)), Promise.resolve(document));
}
function snapshotKey(...parts: string[]) { return JSON.stringify(parts); }
async function snapshotRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const memo = readSnapshot.getStore();
  if (!memo) return read();
  let pending = memo.get(key) as Promise<T> | undefined;
  if (!pending) { pending = read(); memo.set(key, pending); }
  return structuredClone(await pending);
}
function forgetSnapshotReads() { readSnapshot.getStore()?.clear(); requestGlobals.getStore()?.reads.clear(); }

/**
 * One read of each organization's global document per request. The auth
 * build, capability and flag checks, the commerce hook and the handler all read
 * it (eight times for /app-flags). Inside a request scope a repeated readGlobal
 * answers from the first successful read (a fresh copy each time); failures are
 * not kept. Any global or document write in the request forgets what was read,
 * and the scope closes when the response is sent, so work the request leaves
 * running reads the database again.
 */
type RequestGlobalScope = { open: boolean; reads: Map<string, Promise<StoredDocument>> };
const requestGlobals = new AsyncLocalStorage<RequestGlobalScope>();
const requestGlobalScopes = new WeakMap<object, RequestGlobalScope>();
/** For a Fastify onRequest hook: `(request, _reply, done) => runWithRequestGlobalScope(request, done)`. */
export function runWithRequestGlobalScope(request: object, done: () => void) {
  const scope: RequestGlobalScope = { open: true, reads: new Map() };
  requestGlobalScopes.set(request, scope);
  requestGlobals.run(scope, done);
}
export function closeRequestGlobalScope(request: object) {
  const scope = requestGlobalScopes.get(request);
  if (!scope) return;
  scope.open = false;
  scope.reads.clear();
  requestGlobalScopes.delete(request);
}
function forgetRequestGlobals() { requestGlobals.getStore()?.reads.clear(); }

export async function readDocument(orgId: string, collectionValue: string, documentId: string) {
  return snapshotRead(snapshotKey("document", orgId, collectionValue, documentId), () => readDocumentUncached(orgId, collectionValue, documentId));
}
/**
 * Several documents of one collection: one entry per requested id, in order,
 * null where there is no such document. One round trip on PostgreSQL. Throws
 * like readDocument when the organization does not exist or an id is malformed.
 */
export async function readDocuments(orgId: string, collectionValue: string, documentIds: string[]): Promise<Array<StoredDocument | null>> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readDocuments(orgId, collectionValue, documentIds) as Promise<Array<StoredDocument | null>>;
  const collection = assertCollection(collectionValue);
  await readOrganization(orgId);
  return Promise.all(documentIds.map(async (documentId) => {
    const file = documentPath(orgId, collection, documentId);
    return (await pathExists(file)) ? readJsonFile<StoredDocument>(file) : null;
  }));
}
/**
 * One page of a collection's list (docs/architecture/paged-lists.md): filtered, sorted and cut by the store, each
 * document without the `data` fields the caller left out. Only collections with list keys (platform/list-keys.ts).
 * Same organization check as listDocuments; who may see which rows is the caller's to pass as `tags`, so it is
 * applied before the page is cut, never after.
 */
export async function queryDocuments(orgId: string, collectionValue: string, query: DocumentListQuery = {}): Promise<DocumentListPage<StoredDocument>> {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).queryDocuments(orgId, collectionValue, query) as Promise<DocumentListPage<StoredDocument>>;
  return queryListedDocuments(assertCollection(collectionValue), await listDocuments(orgId, collectionValue), query);
}
async function readDocumentUncached(orgId: string, collectionValue: string, documentId: string) {
  if (isFirstMeasurePostgresEnabled()) {
    const load = async () => (await postgresStorage()).readDocument(orgId, collectionValue, documentId) as Promise<StoredDocument>;
    return isCompanyCollection(collectionValue) ? companyRead(orgId, "document", JSON.stringify([collectionValue, documentId]), load) : load();
  }
  const collection = assertCollection(collectionValue);
  await readOrganization(orgId);
  return await readJsonFile<StoredDocument>(documentPath(orgId, collection, documentId));
}

export type UpsertDocumentOptions = {
  replace?: boolean;
  createOnly?: boolean;
  /** Fail instead of creating the document. */
  mustExist?: boolean;
  /** The contact service writing its projection onto a project; see `guardProjectContacts`. */
  contactsProjection?: boolean;
};

/**
 * Open pages are told what changed, so they re-read that and nothing else: which projects (docs/architecture/
 * paged-lists.md) and whose money (docs/architecture/financials-app.md), whoever wrote it, a person, an agent, a
 * processor's webhook or a worker task. One event of a topic per organization a second at most, sent after the write,
 * so a payment that writes six documents is told once; a page that misses one catches up on its next whole read.
 */
export const PROJECT_LIST_CHANGED_TOPIC = "projects.changed";
export const MONEY_CHANGED_TOPIC = "published.financials";
const waitingChanges = new Map<string, { organization_id: string; topic: string; ids: Set<string> }>();
let waitingChangesTimer: ReturnType<typeof setTimeout> | null = null;
function noteChanged(topic: string, organization_id: string, id: string) {
  const key = `${topic}:${organization_id}`, waiting = waitingChanges.get(key) || { organization_id, topic, ids: new Set<string>() };
  waitingChanges.set(key, waiting);
  waiting.ids.add(id);
  if (waitingChangesTimer) return;
  waitingChangesTimer = setTimeout(() => { void flushChangeEvents(); }, 1000);
  waitingChangesTimer.unref?.();
}
/** The projects an event names; for money, "" is money on no project. */
function noteDocumentChanged(orgId: string, collection: string, document: StoredDocument) {
  if (collection === "projects") noteChanged(PROJECT_LIST_CHANGED_TOPIC, orgId, String(document.id));
  else if (collection.startsWith("payment_") || collection === "financing_applications") noteChanged(MONEY_CHANGED_TOPIC, orgId, String(asObject(document.data).project_id || asObject(document.metadata).project_id || ""));
}
/** Sends the waiting change events now. Exported for tests. */
export async function flushChangeEvents() {
  if (waitingChangesTimer) clearTimeout(waitingChangesTimer);
  waitingChangesTimer = null;
  const batch = [...waitingChanges.values()];
  waitingChanges.clear();
  if (!batch.length) return;
  const { publishRealtimeEvent } = await import("./realtime.js");
  // More than a page of ids: the list reads itself again instead.
  for (const { organization_id, topic, ids } of batch) {
    await Promise.resolve(publishRealtimeEvent({ organization_id, topic, payload: ids.size > 100 ? { all: true } : { ids: [...ids] } })).catch(() => undefined);
  }
}

export async function upsertDocument(orgId: string, collectionValue: string, input: JsonObject = {}, options: UpsertDocumentOptions = {}) {
  forgetSnapshotReads();
  try { return await upsertDocumentUnsnapshotted(orgId, collectionValue, input, options); } finally { forgetSnapshotReads(); }
}
async function upsertDocumentUnsnapshotted(orgId: string, collectionValue: string, input: JsonObject = {}, options: UpsertDocumentOptions = {}) {
  const saved = isFirstMeasurePostgresEnabled()
    ? await (await postgresStorage()).upsertDocument(orgId, collectionValue, input, options) as StoredDocument
    : await upsertFileDocument(orgId, collectionValue, input, options);
  // A person's types are their roles: a write that sets roles records the day they changed (assignees/base.ts noteAssigneeTypes).
  const data = asObject(input.data);
  if (collectionValue === "users" && saved?.id && ("access_role_ids" in data || "roles" in data || options.replace)) {
    await import("../assignees/base.js").then(({ noteAssigneeTypes }) => noteAssigneeTypes(orgId, { type: "organization_user", id: String(saved.id) })).catch(() => undefined);
  }
  // A project's address is looked up once and its point stored, for the projects map (projects/location.ts). Not awaited.
  if (collectionValue === "projects" && saved?.id) {
    void import("../projects/location.js").then(({ noteProjectSaved }) => noteProjectSaved(orgId, saved)).catch(() => undefined);
  }
  if (saved?.id) noteDocumentChanged(orgId, collectionValue, saved);
  return saved;
}

/** What the contact service projects onto a project (contacts/records.ts `projectContactsProjection`). */
export const PROJECT_CONTACT_PROJECTION_KEYS = [
  "contacts", "contact_id", "primary_contact_id", "contact_ids", "customer_name", "primary_contact_name",
  "customer_email", "primary_contact_email", "customer_phone", "primary_contact_phone"
] as const;

/** Whether a `contacts` list a writer sent is the stored projection, or a copy of it from before a contact changed. */
function resendsProjection(sent: unknown, stored: unknown) {
  const a = Array.isArray(sent) ? sent : [], b = Array.isArray(stored) ? stored : [];
  if (a.length !== b.length) return false;
  return a.every((raw, index) => {
    const mine = asObject(raw), theirs = asObject(b[index]);
    const id = (row: JsonObject) => String(row.contact_id || row.id || "");
    if (id(mine) !== id(theirs) || String(mine.role || "") !== String(theirs.role || "") || (mine.primary === true) !== (theirs.primary === true)) return false;
    const copied = Number(mine.contact_revision) || 0;
    return (copied > 0 && copied < (Number(theirs.contact_revision) || 0)) || JSON.stringify(mine) === JSON.stringify(theirs);
  });
}

/**
 * A project's contacts are its contact links, changed only through the contacts API
 * (docs/architecture/contacts.md). A project write that sends a `contacts` list other
 * than the stored projection (or a copy of it read before a contact changed) is refused.
 * The projected keys always keep the values the contact service last wrote.
 */
export function guardProjectContacts(collection: string, data: JsonObject, previous: JsonObject, options: UpsertDocumentOptions) {
  if (collection !== "projects" || options.contactsProjection) return data;
  if ("contacts" in data && !resendsProjection(data.contacts, previous.contacts)) {
    throw badRequest("project_contacts_read_only", "A project's contacts cannot be changed by a project write. Use the contacts API (PUT /organizations/:orgId/projects/:projectId/contacts, POST and PATCH /contacts).");
  }
  const next = { ...data };
  for (const key of PROJECT_CONTACT_PROJECTION_KEYS) {
    if (key in previous) next[key] = previous[key];
    else delete next[key];
  }
  // A project with no links yet has an empty list, as the projection writes it.
  if (!Array.isArray(next.contacts)) next.contacts = [];
  return next;
}

async function upsertFileDocument(orgId: string, collectionValue: string, input: JsonObject, options: UpsertDocumentOptions) {
  const collection = assertCollection(collectionValue);
  await readOrganization(orgId);
  const id = input.id ? sanitizeId(String(input.id), "document_id") : generateId(generatedDocumentPrefix(collection));
  const filePath = documentPath(orgId, collection, id);
  return await withDocumentMutationLock(filePath, async () => {
    const exists = await pathExists(filePath);
    const now = nowIso();
    let data = asObject(input.data);
    const metadata = asObject(input.metadata);
    const expectedRevision = Number(input.expected_revision ?? 0);

    if (exists && options.createOnly) throw conflict("document_exists", "This immutable record already exists.");
    if (!exists && expectedRevision) throw conflict("revision_conflict", "The expected document no longer exists.");
    if (!exists && options.mustExist) throw notFound("document_missing", "The document no longer exists.");

    if (["projects", "customers", "resource_custom_fields","organization_custom_fields", "users"].includes(collection)) {
      const previous = exists ? asObject((await readJsonFile<StoredDocument>(filePath)).data) : {};
      data = guardProjectContacts(collection, data, previous, options);
      const fields = await import("../custom_fields/records.js");
      data = await fields.prepareStoredFields(orgId, collection, data, previous);
      await fields.validateStoredFields(orgId, collection, data, previous, options.replace, id);
    }
    if (!exists) {
      const created: StoredDocument = {
        schema_version: PLATFORM_SCHEMA_VERSION,
        id,
        organization_id: sanitizeId(orgId, "organization_id"),
        collection,
        data,
        metadata,
        revision: 1,
        created_at: now,
        updated_at: now
      };
      await writeJsonAtomic(filePath, created);
      if (LOOKUP_DOCUMENT_COLLECTIONS.includes(collection)) await writeFileLookups(created.organization_id, collection, id, [], documentLookupKeys(collection, created));
      return created;
    }

    const current = await readJsonFile<StoredDocument>(filePath);
    if (expectedRevision && expectedRevision !== current.revision) {
      throw conflict("revision_conflict", "Document revision does not match.");
    }
    const nextData = options.replace ? data : { ...asObject(current.data), ...data };
    const next: StoredDocument = {
      ...current,
      data: nextData,
      metadata: options.replace ? metadata : { ...asObject(current.metadata), ...metadata },
      revision: current.revision + 1,
      updated_at: now
    };
    await writeJsonAtomic(filePath, next);
    if (LOOKUP_DOCUMENT_COLLECTIONS.includes(collection)) await writeFileLookups(sanitizeId(orgId, "organization_id"), collection, id, documentLookupKeys(collection, current), documentLookupKeys(collection, next));
    return next;
  });
}

export async function deleteDocument(orgId: string, collectionValue: string, documentId: string) {
  forgetSnapshotReads();
  try { return await deleteDocumentUnsnapshotted(orgId, collectionValue, documentId); } finally { forgetSnapshotReads(); }
}
async function deleteDocumentUnsnapshotted(orgId: string, collectionValue: string, documentId: string) {
  const existing = isFirstMeasurePostgresEnabled()
    ? await (await postgresStorage()).deleteDocument(orgId, collectionValue, documentId)
    : await deleteFileDocument(orgId, collectionValue, documentId);
  // A deleted project no longer has contacts; the contacts themselves stay.
  if (collectionValue === "projects") await (await import("../contacts/records.js")).setProjectContactLinks(orgId, documentId, []);
  if (existing) noteDocumentChanged(orgId, collectionValue, existing as StoredDocument);
  return existing;
}

async function deleteFileDocument(orgId: string, collectionValue: string, documentId: string) {
  const collection = assertCollection(collectionValue);
  await readOrganization(orgId);
  const existing = await readDocument(orgId, collection, documentId);
  await rm(documentPath(orgId, collection, documentId), { force: true });
  if (LOOKUP_DOCUMENT_COLLECTIONS.includes(collection)) await writeFileLookups(sanitizeId(orgId, "organization_id"), collection, sanitizeId(documentId, "document_id"), documentLookupKeys(collection, existing), []);
  return existing;
}

export async function readGlobal(orgId: string): Promise<StoredDocument> {
  const scope = requestGlobals.getStore();
  if (!scope?.open) return readGlobalUncached(orgId);
  const key = String(orgId);
  let pending = scope.reads.get(key);
  if (!pending) {
    pending = readGlobalUncached(orgId);
    scope.reads.set(key, pending);
    pending.catch(() => { if (scope.reads.get(key) === pending) scope.reads.delete(key); });
  }
  return structuredClone(await pending);
}
async function readGlobalUncached(orgId: string) {
  if (isFirstMeasurePostgresEnabled()) return companyRead(orgId, "global", "", async () => (await postgresStorage()).readGlobal(orgId) as Promise<StoredDocument>);
  await readOrganization(orgId);
  if (!(await pathExists(globalPath(orgId)))) {
    const now = nowIso();
    const globalDoc: StoredDocument = {
      schema_version: PLATFORM_SCHEMA_VERSION,
      id: "global",
      organization_id: sanitizeId(orgId, "organization_id"),
      collection: "global",
      data: {},
      metadata: {},
      revision: 1,
      created_at: now,
      updated_at: now
    };
    await writeJsonAtomic(globalPath(orgId), globalDoc);
    return globalDoc;
  }
  return await readJsonFile<StoredDocument>(globalPath(orgId));
}

// The signup journey records every change to an organization's app flags, whoever writes them (docs/architecture/
// signup-journey.md): a write that names the flags, or replaces the whole document, is compared with what was there.
const FLAG_DATA_KEYS = ["app_flags", "feature_flags", "app_flag_overrides"];
const touchesFlags = (data: unknown) => FLAG_DATA_KEYS.some((key) => key in asObject(data));
type JourneyHooks = typeof import("../signup-journey/service.js");
// Dynamic import (the journey reads flags through modules that import this one); recording never fails a write.
async function recordJourney(record: (journey: JourneyHooks) => Promise<unknown>) {
  try { await record(await import("../signup-journey/service.js")); }
  catch (error) { console.error("Signup journey was not recorded:", error instanceof Error ? error.message : error); }
}

export async function saveGlobal(orgId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  const watch = options.replace === true || touchesFlags(input.data);
  const before = watch ? await readGlobal(orgId).catch(() => null) : null;
  forgetRequestGlobals();
  let saved: StoredDocument;
  try { saved = await saveGlobalRecord(orgId, input, options); } finally { forgetRequestGlobals(); }
  if (watch) await recordJourney((journey) => journey.recordFlagWrite(orgId, before?.data, saved.data));
  return saved;
}

async function saveGlobalRecord(orgId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).saveGlobal(orgId, input, options) as Promise<StoredDocument>;
  const current = await readGlobal(orgId);
  const expectedRevision = Number(input.expected_revision ?? 0);
  if (expectedRevision && expectedRevision !== current.revision) {
    throw conflict("revision_conflict", "Global revision does not match.");
  }
  const next: StoredDocument = {
    ...current,
    data: options.replace ? asObject(input.data) : { ...asObject(current.data), ...asObject(input.data) },
    metadata: options.replace ? asObject(input.metadata) : { ...asObject(current.metadata), ...asObject(input.metadata) },
    revision: current.revision + 1,
    updated_at: nowIso()
  };
  await writeJsonAtomic(globalPath(orgId), next);
  return next;
}

// The callback is synchronous and must contain no provider calls or queries.
// Compute read/modify/write values under the same lock instead of saving a
// balance/ledger that was derived from a stale readGlobal snapshot.
export async function mutateGlobal(orgId: string, mutation: (current: JsonObject) => JsonObject) {
  let before: unknown = null;
  let watch = false;
  forgetRequestGlobals();
  let saved: StoredDocument;
  try {
    saved = await mutateGlobalRecord(orgId, (current) => {
      const patch = mutation(current);
      watch = touchesFlags(asObject(patch).data);
      before = asObject(current).data;
      return patch;
    });
  } finally { forgetRequestGlobals(); }
  if (watch) await recordJourney((journey) => journey.recordFlagWrite(orgId, before, saved.data));
  return saved;
}

async function mutateGlobalRecord(orgId: string, mutation: (current: JsonObject) => JsonObject) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).mutateGlobal(orgId, mutation) as Promise<StoredDocument>;
  const normalizedId = sanitizeId(orgId, "organization_id");
  const lockPath = path.join(path.dirname(globalPath(normalizedId)), ".global-mutation.lock");
  return withFileLock(lockPath, async () => {
    const current = await readGlobal(normalizedId);
    const patch = mutation(current);
    return saveGlobalRecord(normalizedId, { ...patch, expected_revision: current.revision });
  });
}

export async function listBranchModules(orgId: string, branchId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).listBranchModules(orgId, branchId) as Promise<BranchModuleDocument[]>;
  await readOrganization(orgId);
  const normalizedBranchId = sanitizeId(branchId || "default", "branch_id");
  const root = branchDataDir(orgId, normalizedBranchId);
  await mkdir(root, { recursive: true });
  const entries = await readdir(root, { withFileTypes: true });
  const modules = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      modules.push(await readJsonFile<BranchModuleDocument>(path.join(root, entry.name)));
    } catch (error) {
      // Ignore incomplete branch module files.
    }
  }
  return modules.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

export async function readBranchModule(orgId: string, branchId: string, moduleId: string) {
  return snapshotRead(snapshotKey("branch_module", orgId, branchId, moduleId), () => readBranchModuleUncached(orgId, branchId, moduleId));
}
async function readBranchModuleUncached(orgId: string, branchId: string, moduleId: string) {
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).readBranchModule(orgId, branchId, moduleId) as Promise<BranchModuleDocument>;
  await readOrganization(orgId);
  return await readJsonFile<BranchModuleDocument>(branchModulePath(orgId, branchId || "default", moduleId));
}

export async function saveBranchModule(orgId: string, branchId: string, moduleId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  forgetSnapshotReads();
  try { return await saveBranchModuleUnsnapshotted(orgId, branchId, moduleId, input, options); } finally { forgetSnapshotReads(); }
}
async function saveBranchModuleUnsnapshotted(orgId: string, branchId: string, moduleId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  if(moduleId==='priority_fields')input={...input,data:(await import('../priority_fields/contracts.js')).normalizePriorityConfiguration(input.data,branchId || 'default')};
  if(moduleId==='project_configuration' && asObject(input.data).priority_fields!==undefined){
    input={...input,data:{...asObject(input.data),priority_fields:(await import('../priority_fields/contracts.js')).normalizePriorityFields(asObject(input.data).priority_fields)}};
  }
  if(moduleId==='contact_settings' && input.data!==undefined){
    if(branchId && branchId!=='default')throw badRequest('contact_settings_branch','Contact settings belong to the organization default branch.');
    input={...input,data:(await import('../contacts/contracts.js')).normalizeContactSettings(input.data)};
  }
  if(moduleId==='variable_mappings' && input.data!==undefined){
    const {terminologyMappingsSchema}=await import('./localization/terminology-schema.js');
    const {withoutDefaultLabels}=await import('./localization/terminology-defaults.js');
    // An organization keeps overrides only: a label equal to the library default is not stored.
    input={...input,data:withoutDefaultLabels(terminologyMappingsSchema.parse(input.data))};
  }
  if (moduleId === "custom_fields" && Array.isArray(asObject(input.data).fields)) {
    const defaults=[...(await import("../contacts/contracts.js")).CONTACT_DEFAULT_FIELDS,...(await import("../custom_fields/contracts.js")).PROJECT_DEFAULT_FIELDS];
    const submitted=asObject(input.data).fields as JsonObject[];
    const previous = await (await import("../custom_fields/records.js")).optional(() => readBranchModule(orgId, branchId || "default", moduleId));
    const prior = asObject(previous?.data);
    const priorFields=Array.isArray(prior.fields)?prior.fields.map(asObject):[];
    const missing=defaults.filter(d=>!submitted.some(f=>(f.entity || "project")===d.entity && (f.path || f.key)===d.path)).map(d=>priorFields.find(f=>(f.entity || "project")===d.entity && (f.path || f.key)===d.path) || d);
    const fields = (await import("../custom_fields/contracts.js")).normalizeDefinitions([...missing,...submitted]);
    const isSharedOwner = (entity:unknown) => (entity !== "project" && entity !== "contact");
    if (branchId !== "default" && fields.some(f => (isSharedOwner(f.entity)))) throw badRequest("custom_field_organization_branch", "Shared resource definitions belong to the default branch.");
    for (const old of [...priorFields,...(Array.isArray(prior.retired_fields)?prior.retired_fields.map(asObject):[])]) {
      const next = fields.find(f=>f.entity === (old.entity || "project") && f.path === (old.path || old.key));
      if (old.type === "platform_phone" && next && (next.type !== old.type || next.cardinality !== old.cardinality)) throw badRequest("platform_phone_managed","Platform phone definitions retain their issued-number type and cardinality.");
    }
    const identity = (f:JsonObject) => `${String(f.entity || "project")}:${String(f.path || f.key)}`;
    const active = new Set(fields.map(identity));
    const retired = new Map<string,JsonObject>();
    for (const raw of [...(Array.isArray(prior.retired_fields) ? prior.retired_fields : []), ...(Array.isArray(prior.fields) ? prior.fields : [])]) {
      const field = asObject(raw);
      if (!active.has(identity(field))) retired.set(identity(field),{...field,enabled:false,read_only:true,retired:true});
    }
    input = { ...input, data:{ ...asObject(input.data), fields, retired_fields:[...retired.values()] } };
  }
  if (isFirstMeasurePostgresEnabled()) return (await postgresStorage()).saveBranchModule(orgId, branchId, moduleId, input, options) as Promise<BranchModuleDocument>;
  await readOrganization(orgId);
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedBranchId = sanitizeId(branchId || "default", "branch_id");
  const normalizedModuleId = sanitizeId(moduleId, "module_id");
  const filePath = branchModulePath(normalizedOrgId, normalizedBranchId, normalizedModuleId);
  const exists = await pathExists(filePath);
  const now = nowIso();
  const expectedRevision = Number(input.expected_revision ?? 0);
  const inputData = asObject(input.data);
  const inputMetadata = asObject(input.metadata);

  const current = exists ? await readJsonFile<BranchModuleDocument>(filePath) : null;
  if (current && expectedRevision && expectedRevision !== Number(current.revision ?? 0)) {
    throw conflict("revision_conflict", "Branch module revision does not match.");
  }

  const next: BranchModuleDocument = current
    ? {
        ...current,
        data: options.replace ? inputData : { ...asObject(current.data), ...inputData },
        metadata: options.replace ? inputMetadata : { ...asObject(current.metadata), ...inputMetadata },
        revision: Number(current.revision ?? 0) + 1,
        updated_at: now
      }
    : {
        schema_version: PLATFORM_SCHEMA_VERSION,
        id: normalizedModuleId,
        organization_id: normalizedOrgId,
        branch_id: normalizedBranchId,
        module: normalizedModuleId,
        data: inputData,
        metadata: inputMetadata,
        revision: 1,
        created_at: now,
        updated_at: now
      };

  next.metadata = {
    ...asObject(next.metadata),
    kind: "branch_module",
    summary: {
      ...deriveBranchModuleSummary(normalizedModuleId, next.data),
      ...asObject(asObject(next.metadata).summary)
    }
  };

  await writeJsonAtomic(filePath, next);
  if (LOOKUP_BRANCH_MODULES.includes(normalizedModuleId)) {
    await writeFileLookups(normalizedOrgId, branchModuleLookupCollection(normalizedModuleId), normalizedBranchId, branchModuleLookupKeys(normalizedModuleId, current), branchModuleLookupKeys(normalizedModuleId, next));
  }
  await upsertBranchModuleReference(normalizedOrgId, normalizedBranchId, normalizedModuleId, next);
  return next;
}

async function upsertBranchModuleReference(orgId: string, branchId: string, moduleId: string, moduleDoc: BranchModuleDocument) {
  let branch: StoredDocument | null = null;
  try {
    branch = await readDocument(orgId, "branch", branchId);
  } catch (error) {
    branch = null;
  }

  const branchData = asObject(branch?.data);
  const modules = asObject(branchData.modules);
  modules[moduleId] = {
    module_id: moduleId,
    document: branchModuleReferencePath(branchId, moduleId),
    revision: moduleDoc.revision,
    updated_at: moduleDoc.updated_at,
    summary: asObject(moduleDoc.metadata).summary || {}
  };

  await upsertDocument(
    orgId,
    "branch",
    {
      id: branchId,
      data: {
        name: String(branchData.name || (branchId === "default" ? "Default Branch" : branchId)),
        ...branchData,
        modules
      },
      metadata: {
        ...asObject(branch?.metadata),
        kind: "branch"
      }
    },
    { replace: !!branch }
  );
}

/** Inside a read snapshot: these media records are read together and answer the snapshot's later reads of each. */
export async function rememberMedia(orgId: string, mediaIds: string[]) {
  const memo = readSnapshot.getStore();
  if (!memo || !mediaIds.length || !(isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled())) return;
  for (const record of await (await postgresStorage()).readMediaRecords(orgId, mediaIds)) memo.set(snapshotKey("media", orgId, String(record.id)), Promise.resolve(record));
}
export async function readMediaMetadata(orgId: string, mediaId: string) {
  const known = readSnapshot.getStore()?.get(snapshotKey("media", orgId, mediaId));
  if (known) return structuredClone(await known) as JsonObject;
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).readMediaMetadata(orgId, mediaId);
  await readOrganization(orgId);
  return await readJsonFile<JsonObject>(mediaMetadataPath(orgId, mediaId));
}

export function normalizeMediaTags(value: unknown) {
  const values = Array.isArray(value) ? value : String(value ?? "").split(",");
  return [...new Set(values
    .map((entry) => String(entry ?? "")
      .trim()
      .replace(/^#+/, "")
      .toLowerCase()
      .replace(/\s+/g, "_")
      .replace(/[^a-z0-9_-]/g, "")
      .replace(/^[_-]+|[_-]+$/g, "")
      .slice(0, 64))
    .filter(Boolean))]
    .slice(0, 50);
}

async function mutateMediaMetadata(orgId: string, mediaId: string, mutate: (media: JsonObject) => JsonObject) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).mutateMediaMetadata(orgId, mediaId, mutate);
  const file = mediaMetadataPath(orgId, mediaId);
  return withDocumentMutationLock(file, async () => {
    const next = mutate(await readMediaMetadata(orgId, mediaId));
    await writeJsonAtomic(file, next);
    return next;
  });
}

export async function updateMediaTags(orgId: string, mediaId: string, tagsValue: unknown) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (media) => {
    const tags = normalizeMediaTags(tagsValue);
    const next = {
      ...media,
      tags,
      metadata: {
        ...asObject(media.metadata),
        tags
      },
      updated_at: nowIso()
    };
    return next;
  });
}

/* Pins a media item to the top of its project's Photos tab, or unpins it. `metadata.pinned` is always written
 * (false when unpinned) so a copy of the photo kept in the project's `photos[]` cannot outlive an unpin;
 * `pinned_at` orders the pinned items, the latest first. */
/**
 * A photo with no project has no project list to be trashed in: its own record says so. `delete` leaves the record,
 * out of the trash and out of every list, as deleting a project's photo for good does. `guard` is asked inside the lock.
 */
export async function setMediaTrash(orgId: string, mediaId: string, state: "trash" | "restore" | "delete", options: { by?: string; guard?: (media: JsonObject) => void } = {}) {
  return await mutateMediaMetadata(sanitizeId(orgId, "organization_id"), sanitizeId(mediaId, "media_id"), (media) => {
    options.guard?.(media);
    const { trashed_at: trashedAt, trashed_by: trashedBy, deleted_at: _deletedAt, ...kept } = media, now = nowIso();
    if (state === "restore") return { ...kept, updated_at: now };
    return { ...kept, trashed_at: trashedAt || now, trashed_by: trashedBy || options.by || "", ...(state === "delete" ? { deleted_at: now } : {}), updated_at: now };
  });
}

export async function setMediaPinned(orgId: string, mediaId: string, pinned: boolean) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (media) => {
    const { pinned: _pinned, pinned_at: _pinnedAt, ...metadata } = asObject(media.metadata);
    const now = nowIso();
    return {
      ...media,
      metadata: pinned ? { ...metadata, pinned: true, pinned_at: now } : { ...metadata, pinned: false },
      updated_at: now
    };
  });
}

/**
 * GP-262: a video's thumbnails, rendered from a still of its first frame that a browser captured (the server has
 * no video decoder). Added once: a video that already has thumbnails keeps them. Returns the record and whether
 * thumbnails were added.
 */
export async function saveMediaVideoPoster(orgId: string, mediaId: string, imageBytes: Buffer) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const current = await readMediaMetadata(normalizedOrgId, normalizedMediaId);
  if (!mediaNeedsVideoPoster(current)) return { media: current, created: false };
  const sharp = (await import("sharp")).default;
  const spaces = isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled();
  const added: Record<string, JsonObject> = {};
  for (const size of VIDEO_POSTER_SIZES) {
    const rendered = await sharp(imageBytes, { failOn: "none" })
      .rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
    const fileName = `thumb_${size}.webp`;
    const relative = `renditions/${fileName}`;
    if (spaces) await (await postgresStorage()).writeMediaObject(normalizedOrgId, normalizedMediaId, relative, rendered.data, "image/webp");
    else {
      await mkdir(path.join(mediaDir(normalizedOrgId, normalizedMediaId), "renditions"), { recursive: true });
      await writeFile(path.join(mediaDir(normalizedOrgId, normalizedMediaId), relative), rendered.data);
    }
    added[`thumb_${size}`] = { path: relative, content_type: "image/webp", file_name: fileName, size_bytes: rendered.data.length, width: rendered.info.width ?? null, height: rendered.info.height ?? null };
  }
  const media = await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (latest) => {
    if (!mediaNeedsVideoPoster(latest)) return latest;
    const variants = { ...asObject(latest.variants), ...added };
    return {
      ...latest,
      variants,
      renditions: Object.entries(variants).filter(([key]) => key !== "original").map(([variant, value]) => ({ variant, ...asObject(value) })),
      poster: { source: "first_frame", created_at: nowIso() }
    };
  });
  return { media, created: true };
}

/**
 * GP-267: writes what a vision model saw in a photo (platform/media_descriptions.ts). `mutate` gets the record's
 * metadata inside the write lock and returns the next metadata, or null to leave the record as it is. Nothing else
 * on the record changes.
 */
export async function mutateMediaDescriptionMetadata(orgId: string, mediaId: string, mutate: (metadata: JsonObject) => JsonObject | null) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  let changed = false;
  const media = await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (latest) => {
    const next = mutate(asObject(latest.metadata));
    if (!next) return latest;
    changed = true;
    return { ...latest, metadata: next };
  });
  return { media, changed };
}

/** Moves a media item to another owner of the same type, as a contact or project merge does. */
export async function reassignMediaOwner(orgId: string, mediaId: string, ownerId: string) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (media) => ({
    ...media,
    owner: { ...asObject(media.owner), id: ownerId },
    updated_at: nowIso()
  }));
}

/**
 * Pairs a photo with a project (`projectId`) or returns it to the organization (`null`). Only the owner and the
 * project fields of its metadata change; files stay where they are (their path comes from the media id).
 * `guard` sees the current record inside the write lock and throws to refuse, so a check and the change are one step;
 * `metadata` is merged into the metadata (undefined removes a key).
 * Callers: projects/media-assignment.ts, which also writes the project's `photos[]`.
 */
export async function setMediaProjectOwner(orgId: string, mediaId: string, projectId: string | null, options: { guard?: (media: JsonObject) => void; metadata?: Record<string, unknown> } = {}) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const project = projectId ? sanitizeId(projectId, "project_id") : "";
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (media) => {
    options.guard?.(media);
    const owner = asObject(media.owner);
    const { project_id: _project, document_collection: _collection, document_id: _document, ...kept } = asObject(media.metadata);
    // A patch value of undefined removes that key.
    const rest = Object.fromEntries(Object.entries({ ...kept, ...(options.metadata || {}) }).filter(([, value]) => value !== undefined)) as JsonObject;
    return {
      ...media,
      owner: project
        ? { ...owner, type: "project", id: project, slot: String(owner.slot || "photos") }
        : { ...owner, type: "organization", id: normalizedOrgId, slot: "photos" },
      metadata: project
        ? { ...rest, project_id: project, field: "photos", document_collection: "projects", document_id: project }
        : rest,
      updated_at: nowIso()
    };
  });
}

/* Renames a media item for display. The stored file path is derived from the
 * media id, so only the human-facing name changes; the extension is preserved
 * from the existing file name so downloads keep opening in the right app. */
export async function renameMedia(orgId: string, mediaId: string, nameValue: unknown) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const requested = String(nameValue ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\-\s]+/, "")
    .trim()
    .slice(0, 160);
  if (!requested) throw badRequest("media_name_required", "A media name is required.");
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (media) => {
    const previousName = String(media.file_name || "");
    const previousExt = /\.([a-z0-9]{1,8})$/i.exec(previousName)?.[1] || "";
    const hasExt = previousExt && new RegExp(`\\.${previousExt}$`, "i").test(requested);
    const fileName = previousExt && !hasExt ? `${requested}.${previousExt}` : requested;
    const base = fileName.replace(/\.[a-z0-9]{1,8}$/i, "") || requested;
    // Downloads read the variant's own file_name first, so rename those too,
    // each keeping its own extension (thumbnails may differ from the original).
    const variants = asObject(media.variants);
    const renamedVariants: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(variants)) {
      const entry = asObject(value);
      const entryName = String(entry.file_name || "");
      const entryExt = /\.([a-z0-9]{1,8})$/i.exec(entryName)?.[1] || previousExt;
      renamedVariants[key] = entryName
        ? { ...entry, file_name: entryExt ? `${base}.${entryExt}` : base }
        : entry;
    }
    const next = {
      ...media,
      file_name: fileName,
      label: requested,
      variants: renamedVariants,
      metadata: {
        ...asObject(media.metadata),
        file_name: fileName,
        label: requested
      },
      updated_at: nowIso()
    };
    return next;
  });
}

export async function storeMediaUpload(orgId: string, input: MediaUploadOptions) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).storeMediaUpload(orgId, input);
  await readOrganization(orgId);
  if (!Buffer.isBuffer(input.bytes) || !input.bytes.length) {
    throw badRequest("empty_media_upload", "The uploaded media file is empty.");
  }

  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const ownerType = sanitizeId(input.ownerType || "organization", "owner_type");
  const ownerId = sanitizeId(input.ownerId || normalizedOrgId, "owner_id");
  const slot = sanitizeId(input.slot || "media", "slot");
  const mediaId = input.id
    ? sanitizeId(input.id, "media_id")
    : input.replaceSlot
      ? sanitizeId(`${ownerType}_${ownerId}_${slot}`, "media_id")
      : generateId("media");
  const originalFileName = sanitizeFileName(input.fileName, "upload");
  const contentType = String(input.contentType || "application/octet-stream").toLowerCase();
  const ext = extensionForMedia(contentType, originalFileName);
  const mediaRoot = mediaDir(normalizedOrgId, mediaId);
  const originalDir = path.join(mediaRoot, "original");
  const renditionsDir = path.join(mediaRoot, "renditions");
  const markupDir = path.join(mediaRoot, "markup");
  await mkdir(originalDir, { recursive: true });
  await mkdir(renditionsDir, { recursive: true });
  await mkdir(markupDir, { recursive: true });

  const storedOriginalName = `original.${ext}`;
  const originalRelativePath = `original/${storedOriginalName}`;
  const pendingWrites: {path:string;bytes:Buffer}[] = [{path:path.join(originalDir, storedOriginalName),bytes:input.bytes}];

  const variants: Record<string, MediaVariant> = {};
  variants.original = {
    path: originalRelativePath,
    content_type: contentType,
    file_name: originalFileName,
    size_bytes: input.bytes.length
  };

  const settings = normalizeProcessingSettings(uploadThumbnailSettings(ownerType, slot, input.thumbnails), input.compression);
  const kind = mediaKind(contentType);
  let imageWidth: number | null = null;
  let imageHeight: number | null = null;
  const processingWarnings: string[] = [];

  if (kind === "image" && contentType !== "image/svg+xml" && contentType !== "image/gif") {
    try {
      const sharp = (await import("sharp")).default;
      const base = sharp(input.bytes, { failOn: "none" });
      const info = await base.metadata();
      imageWidth = typeof info.width === "number" ? info.width : null;
      imageHeight = typeof info.height === "number" ? info.height : null;
      variants.original.width = imageWidth;
      variants.original.height = imageHeight;
      const largestDimension = Math.max(imageWidth || 0, imageHeight || 0);
      const isLargeImage = largestDimension >= settings.thumbnails.largeThreshold;

      if (settings.compression.enabled && largestDimension > settings.compression.maxWidth) {
        const format = settings.compression.format;
        const variantName = settings.compression.variant || `display_${settings.compression.maxWidth}`;
        const fileName = `${variantName}.${extensionForFormat(format)}`;
        const generated = await renderImageVariant(sharp, input.bytes, {
          width: settings.compression.maxWidth,
          format,
          quality: settings.compression.quality
        });
        pendingWrites.push({path:path.join(renditionsDir, fileName),bytes:generated.bytes});
        variants[variantName] = {
          path: `renditions/${fileName}`,
          content_type: contentTypeForFormat(format),
          file_name: fileName,
          size_bytes: generated.bytes.length,
          width: generated.width,
          height: generated.height
        };
      }

      if (settings.thumbnails.enabled && (!settings.thumbnails.largeOnly || isLargeImage)) {
        for (const size of settings.thumbnails.sizes) {
          const variantName = `thumb_${size}`;
          const format = settings.thumbnails.format;
          const fileName = `${variantName}.${extensionForFormat(format)}`;
          const generated = await renderImageVariant(sharp, input.bytes, {
            width: size,
            height: size,
            fit: "inside",
            format,
            quality: settings.thumbnails.quality
          });
          pendingWrites.push({path:path.join(renditionsDir, fileName),bytes:generated.bytes});
          variants[variantName] = {
            path: `renditions/${fileName}`,
            content_type: contentTypeForFormat(format),
            file_name: fileName,
            size_bytes: generated.bytes.length,
            width: generated.width,
            height: generated.height
          };
        }
      }
    } catch (error) {
      processingWarnings.push(error instanceof Error ? error.message : "Image processing failed.");
    }
  }

  const { withStorageAllowance } = await import("../platform-billing/storage-allowance.js");
  return withStorageAllowance(orgId, mediaId, Object.values(variants).reduce((sum,v)=>sum+Number(v.size_bytes||0),0), async()=>{
  (await import("./external_work.js")).noteExternalWork("media_object_put");
  for(const file of pendingWrites)await writeFile(file.path,file.bytes);
  const now = nowIso();
  const markup = await writeInitialMarkup(normalizedOrgId, mediaId, input.markup);
  const metadata = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id: mediaId,
    organization_id: normalizedOrgId,
    scope: String(input.scope || input.collection || ownerType),
    collection: String(input.collection || ""),
    owner: {
      type: ownerType,
      id: ownerId,
      slot
    },
    kind,
    content_type: contentType,
    file_name: originalFileName,
    size_bytes: input.bytes.length,
    width: imageWidth,
    height: imageHeight,
    variants,
    renditions: Object.entries(variants)
      .filter(([key]) => key !== "original")
      .map(([key, value]) => ({ variant: key, ...value })),
    markup,
    processing: {
      thumbnails: settings.thumbnails,
      compression: settings.compression,
      warnings: processingWarnings
    },
    metadata: {
      ...asObject(input.metadata),
      ...(normalizeMediaTags(asObject(input.metadata).tags).length
        ? { tags: normalizeMediaTags(asObject(input.metadata).tags) }
        : {})
    },
    created_at: now,
    updated_at: now
  };

  await writeJsonAtomic(mediaMetadataPath(normalizedOrgId, mediaId), metadata);
  return metadata;
  });
}

async function renderImageVariant(
  sharp: unknown,
  bytes: Buffer,
  options: { width: number; height?: number; fit?: "inside" | "cover"; format: "webp" | "jpeg" | "png"; quality: number }
) {
  const factory = sharp as (input: Buffer, options?: JsonObject) => {
    rotate: () => {
      resize: (options: JsonObject) => {
        webp: (options: JsonObject) => { toBuffer: (options?: JsonObject) => Promise<{ data: Buffer; info: { width?: number; height?: number } }> };
        jpeg: (options: JsonObject) => { toBuffer: (options?: JsonObject) => Promise<{ data: Buffer; info: { width?: number; height?: number } }> };
        png: (options: JsonObject) => { toBuffer: (options?: JsonObject) => Promise<{ data: Buffer; info: { width?: number; height?: number } }> };
      };
    };
  };
  const pipeline = factory(bytes, { failOn: "none" }).rotate().resize({
    width: options.width,
    height: options.height,
    fit: options.fit || "inside",
    withoutEnlargement: true
  });
  const output = options.format === "jpeg"
    ? pipeline.jpeg({ quality: options.quality, mozjpeg: true })
    : options.format === "png"
      ? pipeline.png({ compressionLevel: 9 })
      : pipeline.webp({ quality: options.quality });
  const result = await output.toBuffer({ resolveWithObject: true });
  return {
    bytes: result.data,
    width: typeof result.info.width === "number" ? result.info.width : null,
    height: typeof result.info.height === "number" ? result.info.height : null
  };
}

/**
 * GP-259: the `thumb_<size>_markup` renditions of a photo, for a store whose files are objects (Postgres + Spaces):
 * each thumbnail size with the photo's markup drawn into it, written beside the plain ones, then recorded on the media
 * record with the layer revision they show. The record is read again inside its write lock, so nothing written
 * meanwhile is lost.
 */
async function refreshStoredMarkupThumbnails(orgId: string, mediaId: string, layerValue: unknown) {
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const layer = asObject(layerValue);
  const media = await readMediaMetadata(normalizedOrgId, normalizedMediaId);
  const contentType = String(media.content_type || "").toLowerCase();
  if (String(media.kind || mediaKind(contentType)) !== "image" || contentType === "image/svg+xml") return media;
  const variants = asObject(media.variants);
  const configuredSizes = Array.isArray(asObject(asObject(media.processing).thumbnails).sizes) ? asObject(asObject(media.processing).thumbnails).sizes as unknown[] : [];
  const existingSizes = Object.keys(variants).map((variant) => variant.match(/^thumb_(\d+)$/)?.[1]).filter(Boolean);
  const sizes = [...new Set([...configuredSizes, ...existingSizes, 320].map((value) => numberInRange(value, 0, 32, 2400)).filter(Boolean))].sort((a, b) => a - b);
  const original = await readMediaFile(normalizedOrgId, normalizedMediaId, "original");
  const sharp = (await import("sharp")).default;
  const data = asObject(layer.data);
  const added: Record<string, JsonObject> = {};
  for (const size of sizes) {
    const base = await sharp(original.bytes, { failOn: "none" })
      .rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    const overlay = markupThumbnailSvg(data, base.info.width, base.info.height);
    const generated = overlay
      ? await sharp(base.data).composite([{ input: Buffer.from(overlay) }]).webp({ quality: 82 }).toBuffer({ resolveWithObject: true })
      : base;
    const variantName = `thumb_${size}_markup`;
    const fileName = `${variantName}.webp`;
    await (await postgresStorage()).writeMediaObject(normalizedOrgId, normalizedMediaId, `renditions/${fileName}`, generated.data, "image/webp");
    added[variantName] = {
      path: `renditions/${fileName}`, content_type: "image/webp", file_name: fileName, size_bytes: generated.data.length,
      width: generated.info.width, height: generated.info.height, updated_at: String(layer.updated_at || nowIso()), markup_revision: Number(layer.revision || 0)
    };
  }
  return await mutateMediaMetadata(normalizedOrgId, normalizedMediaId, (latest) => {
    const current = asObject(asObject(latest.markup_thumbnail));
    // A newer save has already drawn its own thumbnails.
    if (Number(current.revision || 0) > Number(layer.revision || 0)) return latest;
    const next = { ...asObject(latest.variants), ...added };
    return {
      ...latest,
      variants: next,
      renditions: Object.entries(next).filter(([key]) => key !== "original").map(([variant, value]) => ({ variant, ...asObject(value) })),
      markup_thumbnail: { layer_id: String(layer.id || "photo_markup"), revision: Number(layer.revision || 0), updated_at: String(layer.updated_at || nowIso()), variants: Object.keys(added) }
    };
  });
}

async function refreshMarkupThumbnailVariants(orgId: string, mediaId: string, media: JsonObject, layer: JsonObject) {
  const contentType = String(media.content_type || "").toLowerCase();
  if (String(media.kind || mediaKind(contentType)) !== "image" || contentType === "image/svg+xml") return media;
  const variants = { ...asObject(media.variants) };
  const original = asObject(variants.original);
  const originalPath = String(original.path || "");
  if (!originalPath || originalPath.includes("..") || path.isAbsolute(originalPath)) return media;

  const processing = asObject(media.processing);
  const thumbnailSettings = asObject(processing.thumbnails);
  const configuredSizes = Array.isArray(thumbnailSettings.sizes) ? thumbnailSettings.sizes : [];
  const existingSizes = Object.keys(variants)
    .map((variant) => variant.match(/^thumb_(\d+)$/)?.[1])
    .filter(Boolean);
  const sizes = [...new Set([...configuredSizes, ...existingSizes, 320]
    .map((value) => numberInRange(value, 0, 32, 2400))
    .filter(Boolean))]
    .sort((a, b) => a - b);
  const originalBytes = await readFile(path.join(mediaDir(orgId, mediaId), originalPath));
  const sharp = (await import("sharp")).default;
  const data = asObject(layer.data);
  const generatedVariants: string[] = [];

  for (const size of sizes) {
    const base = await sharp(originalBytes, { failOn: "none" })
      .rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    const overlay = markupThumbnailSvg(data, base.info.width, base.info.height);
    const generated = overlay
      ? await sharp(base.data)
        .composite([{ input: Buffer.from(overlay) }])
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true })
      : base;
    const variantName = `thumb_${size}_markup`;
    const fileName = `${variantName}.webp`;
    await writeFile(path.join(mediaDir(orgId, mediaId), "renditions", fileName), generated.data);
    variants[variantName] = {
      path: `renditions/${fileName}`,
      content_type: "image/webp",
      file_name: fileName,
      size_bytes: generated.data.length,
      width: generated.info.width,
      height: generated.info.height,
      updated_at: String(layer.updated_at || nowIso()),
      markup_revision: Number(layer.revision || 0)
    };
    generatedVariants.push(variantName);
  }

  return {
    ...media,
    variants,
    renditions: Object.entries(variants)
      .filter(([key]) => key !== "original")
      .map(([key, value]) => ({ variant: key, ...asObject(value) })),
    markup_thumbnail: {
      layer_id: String(layer.id || "photo_markup"),
      revision: Number(layer.revision || 0),
      updated_at: String(layer.updated_at || nowIso()),
      variants: generatedVariants
    }
  };
}

async function writeInitialMarkup(orgId: string, mediaId: string, input: unknown) {
  const markup = asObject(input);
  const rawLayers = Array.isArray(markup.layers) ? markup.layers : [];
  const layers = [];
  for (const rawLayer of rawLayers) {
    const layer = asObject(rawLayer);
    const layerId = sanitizeId(String(layer.id || layer.layer_id || `layer_${layers.length + 1}`), "markup_layer_id");
    const saved = await writeMediaMarkupLayerFile(orgId, mediaId, layerId, asObject(layer.data ?? layer.markup ?? layer), {
      name: String(layer.name || layerId),
      source: String(layer.source || "upload")
    });
    layers.push({
      id: layerId,
      path: `markup/${layerId}.json`,
      revision: saved.revision,
      updated_at: saved.updated_at,
      name: String(layer.name || layerId),
      source: String(layer.source || "upload")
    });
  }
  return {
    layers,
    current_layer_id: String(markup.current_layer_id || markup.currentLayerId || layers[0]?.id || "") || null
  };
}

export async function readMediaMarkupLayer(orgId: string, mediaId: string, layerId: string) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).readMediaMarkupLayer(orgId, mediaId, layerId);
  await readMediaMetadata(orgId, mediaId);
  return await readJsonFile<JsonObject>(mediaMarkupPath(orgId, mediaId, layerId));
}

export async function saveMediaMarkupLayer(orgId: string, mediaId: string, layerId: string, data: JsonObject = {}, metadata: JsonObject = {}) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) {
    const saved = await (await postgresStorage()).saveMediaMarkupLayer(orgId, mediaId, layerId, data, metadata);
    // GP-259: the thumbnails show the markup as part of the photo here too (the file store makes them in its own save).
    if (layerId !== "photo_markup" && layerId !== "markup_photo_markup") return saved;
    try {
      return { ...saved, media: await refreshStoredMarkupThumbnails(orgId, mediaId, saved.layer) };
    } catch (error) {
      console.warn("Markup thumbnails were not made", mediaId, error instanceof Error ? error.message : error);
      return saved;
    }
  }
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const normalizedLayerId = sanitizeId(layerId, "markup_layer_id");
  const metadataPath = mediaMetadataPath(normalizedOrgId, normalizedMediaId);
  return await withDocumentMutationLock(metadataPath, async () => {
    const layer = await writeMediaMarkupLayerFile(normalizedOrgId, normalizedMediaId, normalizedLayerId, data, metadata);
    let media = await readMediaMetadata(normalizedOrgId, normalizedMediaId);
    const markup = asObject(media.markup);
    const layers = Array.isArray(markup.layers) ? markup.layers.map((entry) => asObject(entry)) : [];
    const reference = {
      id: normalizedLayerId,
      path: `markup/${normalizedLayerId}.json`,
      revision: layer.revision,
      updated_at: layer.updated_at,
      ...asObject(metadata)
    };
    const index = layers.findIndex((entry) => String(entry.id || entry.layer_id) === normalizedLayerId);
    if (index >= 0) layers[index] = { ...layers[index], ...reference };
    else layers.push(reference);
    media = {
      ...media,
      markup: {
        ...markup,
        layers,
        current_layer_id: markup.current_layer_id || normalizedLayerId
      },
      updated_at: nowIso()
    };
    if (normalizedLayerId === "photo_markup" || normalizedLayerId === "markup_photo_markup") {
      media = await refreshMarkupThumbnailVariants(normalizedOrgId, normalizedMediaId, media, layer);
    }
    await writeJsonAtomic(metadataPath, media);
    return { media, layer };
  });
}

async function writeMediaMarkupLayerFile(orgId: string, mediaId: string, layerId: string, data: JsonObject = {}, metadata: JsonObject = {}) {
  await readOrganization(orgId);
  const normalizedOrgId = sanitizeId(orgId, "organization_id");
  const normalizedMediaId = sanitizeId(mediaId, "media_id");
  const normalizedLayerId = sanitizeId(layerId, "markup_layer_id");
  const now = nowIso();
  const filePath = mediaMarkupPath(normalizedOrgId, normalizedMediaId, normalizedLayerId);
  let existing: JsonObject | null = null;
  try {
    existing = await readJsonFile<JsonObject>(filePath);
  } catch (error) {
    existing = null;
  }
  const layer = {
    schema_version: PLATFORM_SCHEMA_VERSION,
    id: normalizedLayerId,
    media_id: normalizedMediaId,
    organization_id: normalizedOrgId,
    data: asObject(data),
    metadata: { ...asObject(existing?.metadata), ...asObject(metadata) },
    revision: Number(existing?.revision ?? 0) + 1,
    created_at: String(existing?.created_at || now),
    updated_at: now
  };
  await writeJsonAtomic(filePath, layer);
  return layer;
}

export async function listMedia(orgId: string) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).listMedia(orgId);
  await readOrganization(orgId);
  const root = path.join(orgDir(orgId), "media");
  await mkdir(root, { recursive: true });
  const entries = await readdir(root, { withFileTypes: true });
  const media = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      media.push(await readJsonFile<JsonObject>(mediaMetadataPath(orgId, entry.name)));
    } catch (error) {
      // Ignore incomplete media folders.
    }
  }
  return media.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

/** Bytes of retained media (originals plus renditions) per kind of media, for the storage breakdown. */
export async function mediaStorageByKind(orgId: string) {
  const media = await listMedia(orgId);
  const kinds: Record<string, { bytes: number; count: number }> = {};
  for (const item of media) {
    const variantBytes = Object.values(asObject(item.variants)).reduce<number>((sum, variant) => sum + Math.max(0, Number(asObject(variant).size_bytes || 0)), 0);
    const bytes = variantBytes || Math.max(0, Number(item.size_bytes || 0));
    const contentType = String(item.content_type || "").toLowerCase();
    const kind = contentType.startsWith("image/") ? "image" : contentType.startsWith("video/") ? "video" : contentType.startsWith("audio/") ? "audio" : contentType === "application/pdf" ? "pdf" : String(item.kind || "file");
    const entry = kinds[kind] || (kinds[kind] = { bytes: 0, count: 0 });
    entry.bytes += bytes;
    entry.count += 1;
  }
  return kinds;
}

export async function mediaStorageUsage(orgId: string) {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).mediaStorageUsage(orgId);
  const media = await listMedia(orgId);
  const usedBytes = media.reduce<number>((total, item) => {
    const variants = asObject(item.variants);
    const variantBytes = Object.values(variants).reduce<number>((sum, variant) => {
      const entry = asObject(variant);
      return sum + Math.max(0, Number(entry.size_bytes || 0));
    }, 0);
    return total + (variantBytes || Math.max(0, Number(item.size_bytes || 0)));
  }, 0);
  return {
    organization_id: sanitizeId(orgId, "organization_id"),
    used_bytes: usedBytes,
    media_count: media.length,
    updated_at: nowIso()
  };
}

export async function readMediaFile(orgId: string, mediaId: string, variantValue = "original") {
  if (isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled()) return (await postgresStorage()).readMediaFile(orgId, mediaId, variantValue);
  const metadata = await readMediaMetadata(orgId, mediaId);
  const variant = sanitizeId(variantValue || "original", "variant");
  const entry = mediaVariantEntry(metadata, variant);
  const relativePath = String(entry.path || "");
  if (!relativePath || relativePath.includes("..") || path.isAbsolute(relativePath)) {
    throw notFound("media_variant_not_found", "The requested media variant was not found.");
  }
  const filePath = path.join(mediaDir(orgId, mediaId), relativePath);
  return {
    metadata,
    variant,
    contentType: String(entry.content_type || metadata.content_type || "application/octet-stream"),
    fileName: String(entry.file_name || metadata.file_name || `${mediaId}`),
    bytes: await readFile(filePath)
  };
}

function platformConfigurationPath(name: string) {
  if (!/^[a-z][a-z0-9_]{0,79}$/.test(name)) throw badRequest("invalid_configuration_name", "Invalid configuration name.");
  return path.join(storageRoot(), "config", `${name}.json`);
}
export async function readPlatformConfiguration(name: string): Promise<JsonObject | null> {
  const file = platformConfigurationPath(name);
  if (isFirstMeasurePostgresEnabled()) return companyCached(PLATFORM_SCOPE, "configuration", name, async () => (await postgresStorage()).readControlDocument("configuration", name), { platform: true });
  try { return await readJsonFile<JsonObject>(file); }
  catch (error) { if ((error as { code?: string; statusCode?: number }).code === "ENOENT" || (error as { statusCode?: number }).statusCode === 404) return null; throw error; }
}
export async function mutatePlatformConfiguration(name: string, mutate: (current: JsonObject | null) => JsonObject): Promise<JsonObject> {
  const file = platformConfigurationPath(name);
  if (isFirstMeasurePostgresEnabled()) return (await (await postgresStorage()).mutateControlDocument("configuration", name, mutate))!;
  return withDocumentMutationLock(file, async () => {
    const next = mutate(await readPlatformConfiguration(name));
    await writeJsonAtomic(file, next);
    return next;
  });
}
