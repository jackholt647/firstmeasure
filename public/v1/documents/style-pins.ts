// What a document is styled by (docs/architecture/document-themes.md, "A document pins its style"): the theme version
// and the branding version that were current when it was made. Publishing a theme or changing the company's branding
// reaches only documents made afterwards; a document moves to newer ones only when someone chooses it (the document
// editor's style switch, the assistant's proposal_builder_style and proposal_builder_style_update).
//
// Theme versions are the theme's published versions (documents/storage.ts, immutable and checksummed). Branding has
// no versions of its own: it is layered from several records (documents/service.ts organizationBranding), so a
// branding version is the resolved branding for a branch, logo inlined, stored once under its own sha256 in
// `document_branding_versions`. Equal branding is one record; a change makes a new one; nothing is ever rewritten.

import { createHash } from "node:crypto";
import { badRequest } from "../platform/errors.js";
import { readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { DOCUMENT_SCHEMA_VERSION } from "./schemas.js";
import { readDocumentTheme, readDocumentThemeVersion } from "./storage.js";
import { documentType } from "./types/registry.js";

export const DOCUMENT_BRANDING_VERSION_COLLECTION = "document_branding_versions";
export const BRANDING_VERSION_KIND = "document_branding_version";
/** The theme a document with no theme of its own is drawn in (documents/service.ts resolveInstanceTheme). */
export const FALLBACK_THEME_ID = "thm_margin";

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}
function cleanText(value: unknown) {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

/** JSON with its keys in order, so equal values hash equal. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as JsonObject).filter((key) => (value as JsonObject)[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as JsonObject)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
export function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

// --- themes ------------------------------------------------------------------------------------------------------

/** The theme a document is drawn in when it names none: its type's default, else the platform's. */
export function fallbackThemeId(type: string) {
  return cleanText(asObject(documentType(cleanText(type))).default_theme_id) || FALLBACK_THEME_ID;
}

/** The newest published version of a theme in this organization (0 when it has none). */
export async function currentThemeVersion(orgId: string, themeId: string) {
  const theme = await readDocumentTheme(orgId, themeId).catch(() => null);
  const named = Number(asObject(theme).current_version || 0);
  if (named > 0) return named;
  return Number(asObject(await readDocumentThemeVersion(orgId, themeId).catch(() => null)).version || 0);
}

/**
 * A theme reference pinned to a version that exists here: the version it names, when this organization has it;
 * otherwise the theme's newest. With no theme named, the document type's fallback. Null only when the theme has
 * no published version at all (an unpublished theme draws nothing either way).
 */
export async function pinThemeRef(orgId: string, themeRef: unknown, type: string): Promise<JsonObject | null> {
  const ref = asObject(themeRef);
  // A document with no theme of its own is drawn in its type's default: pinned like any other, marked `implied` so
  // it still reads as "no theme chosen" (the documents app's "Template default").
  const implied = !cleanText(ref.theme_id) || ref.implied === true;
  const themeId = cleanText(ref.theme_id) || fallbackThemeId(type);
  const asked = Number(ref.version || 0);
  const version = asked > 0 && await readDocumentThemeVersion(orgId, themeId, asked).catch(() => null) ? asked : await currentThemeVersion(orgId, themeId);
  if (!(version > 0)) return implied ? null : { theme_id: themeId };
  return { theme_id: themeId, version, ...(implied ? { implied: true } : {}) };
}

/** The same theme reference without its version, so it pins the theme's newest (an explicit restyle). */
export function newestOf(themeRef: unknown): JsonObject | null {
  const ref = asObject(themeRef);
  if (!cleanText(ref.theme_id)) return null;
  return { theme_id: cleanText(ref.theme_id), ...(ref.implied === true ? { implied: true } : {}) };
}

/** The theme a document's author chose (none when it is drawn in its type's default). */
export function chosenThemeId(document: JsonObject) {
  const ref = asObject(document.theme_ref);
  return ref.implied === true ? "" : cleanText(ref.theme_id);
}

// --- branding ----------------------------------------------------------------------------------------------------

/** The branding a document made now would get: the layered branding and the logo it resolves to, inlined. */
export async function currentBrandingRecord(orgId: string, branchId: string) {
  const service = await import("./service.js");
  const branch = cleanText(branchId) || "default";
  const branding = await service.organizationBranding(orgId, branch);
  const entities = await service.documentScopeEntities(orgId, {}, {});
  // Static resolution inlines the logo (a data URI), so the version keeps the picture as it was: the logo slot's
  // file can be replaced under the same media id.
  const logoUrl = await service.organizationLogoUrl(orgId, branding, asObject(entities.org), true).catch(() => "");
  return { branch_id: branch, branding: portableBranding(branding), logo_url: cleanText(logoUrl) };
}

/**
 * Branding without where its logo was found (media ids, storage paths, which hold the organization's id): the logo
 * is kept inlined beside it. What is left (colors, fonts, words) means the same in any organization, so a version
 * copied to another organization (platform/org-copy) is unchanged and its checksum still holds.
 */
export function portableBranding(branding: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(asObject(branding))) {
    if (/logo|media/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function brandingVersionId(checksum: string) {
  return `docbrand_${checksum.slice(0, 40)}`;
}

/** Stores a branding record as a version (once: equal records are one) and returns its reference. */
export async function storeBrandingVersion(orgId: string, record: { branch_id: string; branding: JsonObject; logo_url: string }) {
  const content = { branch_id: record.branch_id, branding: record.branding, logo_url: record.logo_url };
  const checksum = sha256(canonicalJson(content));
  const id = brandingVersionId(checksum);
  const existing = await readDocument(orgId, DOCUMENT_BRANDING_VERSION_COLLECTION, id).catch(() => null);
  if (!existing) {
    await upsertDocument(orgId, DOCUMENT_BRANDING_VERSION_COLLECTION, {
      id,
      data: { schema_version: DOCUMENT_SCHEMA_VERSION, id, kind: BRANDING_VERSION_KIND, organization_id: orgId, ...content, checksum, created_at: new Date().toISOString() },
      metadata: { kind: BRANDING_VERSION_KIND, branch_id: record.branch_id }
    }, { createOnly: true }).catch(async (error) => {
      // Two documents made at once with the same branding: the other wrote the same record.
      if (!await readDocument(orgId, DOCUMENT_BRANDING_VERSION_COLLECTION, id).catch(() => null)) throw error;
    });
  }
  return { branding_id: id, checksum };
}

/** Pins the branding current now for a branch. */
export async function pinBranding(orgId: string, branchId: string) {
  return await storeBrandingVersion(orgId, await currentBrandingRecord(orgId, branchId));
}

/** A pinned branding version, checked against its checksum; null when the reference names none here. */
export async function readBrandingVersion(orgId: string, brandingRef: unknown) {
  const ref = asObject(brandingRef);
  const id = cleanText(ref.branding_id);
  if (!id) return null;
  const row = await readDocument(orgId, DOCUMENT_BRANDING_VERSION_COLLECTION, id).catch(() => null);
  const data = asObject(asObject(row).data);
  if (!Object.keys(data).length) return null;
  const content = { branch_id: cleanText(data.branch_id), branding: asObject(data.branding), logo_url: cleanText(data.logo_url) };
  const checksum = sha256(canonicalJson(content));
  if (checksum !== cleanText(data.checksum) || (cleanText(ref.checksum) && cleanText(ref.checksum) !== checksum)) {
    throw badRequest("document_branding_checksum", "A document's branding version does not match its checksum.", { branding_id: id });
  }
  return { ...content, checksum, branding_id: id };
}

// --- a document's pins -------------------------------------------------------------------------------------------

/**
 * The pins a document gets when it is made: the theme version it names (or its theme's newest) and the branding
 * version it names when this organization has it (a copy of a document keeps its copy's), else the current one.
 */
export async function documentStylePins(orgId: string, document: JsonObject) {
  const keptBranding = await readBrandingVersion(orgId, document.branding_ref).catch(() => null);
  return {
    theme_ref: await pinThemeRef(orgId, document.theme_ref, cleanText(document.document_type)),
    branding_ref: keptBranding ? { branding_id: keptBranding.branding_id, checksum: keptBranding.checksum } : await pinBranding(orgId, cleanText(document.branch_id) || "default")
  };
}

/** Whether a document is pinned to the newest theme version and the current branding (the editor's notice). */
export async function documentStyleStatus(orgId: string, document: JsonObject) {
  const themeRef = asObject(document.theme_ref);
  const themeId = cleanText(themeRef.theme_id) || fallbackThemeId(cleanText(document.document_type));
  const pinnedTheme = Number(themeRef.version || 0) || null;
  const latestTheme = await currentThemeVersion(orgId, themeId) || null;
  const brandingRef = asObject(document.branding_ref);
  const current = await currentBrandingRecord(orgId, cleanText(document.branch_id) || "default");
  const currentChecksum = sha256(canonicalJson(current));
  const pinnedChecksum = cleanText(brandingRef.checksum) || null;
  return {
    theme: { theme_id: themeId, version: pinnedTheme, latest_version: latestTheme, newer: Boolean(latestTheme && pinnedTheme && latestTheme > pinnedTheme) },
    branding: { branding_id: cleanText(brandingRef.branding_id) || null, newer: Boolean(pinnedChecksum && pinnedChecksum !== currentChecksum) },
    newer_available: Boolean((latestTheme && pinnedTheme && latestTheme > pinnedTheme) || (pinnedChecksum && pinnedChecksum !== currentChecksum))
  };
}

// --- pinning an organization's documents ---------------------------------------------------------------------------

function isSigned(document: JsonObject) {
  return ["signed", "completed"].includes(cleanText(document.status));
}

/**
 * Pins documents that are not pinned yet (made before pins existed: `unpinned`, the platform worker's
 * `document-style-pins` task), or moves every document not sent yet to its theme's newest version and the current
 * branding (`restyle`: a Signup Suite launch, after it gives the copy its own logo and colors). Signed documents
 * never change, and a document drawn by a module keeps what the module captured.
 */
export async function pinOrganizationDocuments(orgId: string, mode: "unpinned" | "restyle") {
  const storage = await import("./storage.js");
  if (mode === "restyle") {
    // The library's theme copies take the organization's colors when it changes them (library-copies.ts): newest first.
    await (await import("./library-copies.js")).ensureDefaultDocumentAssets(orgId).catch(() => null);
  }
  const totals = { checked: 0, pinned: 0, failed: 0, error: "" };
  const brandings = new Map<string, JsonObject>();
  for (const document of await storage.listOrganizationDocuments(orgId)) {
    totals.checked += 1;
    if (isSigned(document) || cleanText(asObject(document.module_ref).execution_id) || cleanText(document.source) === "uploaded") continue;
    const themeRef = asObject(document.theme_ref);
    const brandingRef = asObject(document.branding_ref);
    if (mode === "unpinned" && Number(themeRef.version || 0) > 0 && cleanText(brandingRef.branding_id)) continue;
    // A sent document is what its recipients and an open signing package (signing/service.ts signingSource) have.
    if (cleanText(asObject(document.delivery).sent_at) || !["", "draft", "needs_review", "issued"].includes(cleanText(document.status))) continue;
    const branch = cleanText(document.branch_id) || "default";
    try {
      const theme = mode === "restyle" || !(Number(themeRef.version || 0) > 0)
        ? await pinThemeRef(orgId, newestOf(themeRef), cleanText(document.document_type))
        : themeRef;
      let branding = mode === "unpinned" && cleanText(brandingRef.branding_id) ? brandingRef : brandings.get(branch);
      if (!branding) { branding = await pinBranding(orgId, branch); brandings.set(branch, branding); }
      await storage.saveDocumentInstance(orgId, cleanText(document.id), { ...document, theme_ref: theme, branding_ref: branding }, { expectedRevision: Number(document.revision || 0) || undefined });
      totals.pinned += 1;
    } catch (error) {
      // Edited at this moment: the next run pins it.
      totals.failed += 1; totals.error = error instanceof Error ? error.message : String(error);
    }
  }
  return totals;
}

/** The platform worker's `document-style-pins` task: every organization's unsent documents made before pins existed. */
export async function sweepUnpinnedDocuments() {
  const { listOrganizationIdsWithDocuments } = await import("../platform/storage.js");
  const totals = { organizations: 0, checked: 0, pinned: 0, failed: 0, errors: [] as string[] };
  for (const orgId of await listOrganizationIdsWithDocuments("documents")) {
    const result = await pinOrganizationDocuments(orgId, "unpinned").catch((error) => ({ checked: 0, pinned: 0, failed: 1, error: error instanceof Error ? error.message : String(error) }));
    if (result.error && totals.errors.length < 10) totals.errors.push(`${orgId}: ${result.error}`);
    totals.organizations += 1; totals.checked += result.checked; totals.pinned += result.pinned; totals.failed += result.failed;
  }
  return totals;
}
