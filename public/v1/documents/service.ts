import { canAccessDepartmentResource, hasResourcePermission } from "../workforce/department-access.js";
import { syncDocumentRun } from "./flow-runs.js";
import { readDefaultDocumentThemeId, readDocumentDeliveryDefaults, documentCustomerComplete } from "./settings.js";
import { documentTags } from "./tags.js";
import { companyDocumentLanguage } from "../platform/localization/documents.js";
import { serverLanguage } from "../platform/localization/server.js";
import { resolveContext, type LanguageSnapshot } from "../platform/localization/core.js";
import { createHash, randomUUID } from "node:crypto";

import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import {
  listDocuments,
  readBranchModule,
  readDocument,
  readGlobal,
  readMediaFile,
  readMediaMetadata,
  readOrganization,
  storeMediaUpload,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { hasPermission } from "../platform/auth.js";
import { inferSignatureDefinitions, signatureDefinitions, publicSignatureOutputs } from "./signing/model.js";
import { withSigningLock, withDocumentWorkLock, packageForSnapshot, packagesForDocument } from "./signing/store.js";
import { withDocumentChange } from "./versions/context.js";
import { documentStylePins, newestOf, pinBranding, pinThemeRef, readBrandingVersion } from "./style-pins.js";
import { assertSigningEditable, validateSigningIssue, issueSigningPackage, revokeSigningPackages, publicSigningAccess, internalSigningAccess, presentedSigningAccess, acceptSigning, signingPdf, signingStatus } from "./signing/service.js";
import { listProjectObligations, listProjectPayments, obligationCreditedCents, obligationPaidCents } from "../payments/storage.js";
import { normalizeScheduleRows, resolveScheduleItems } from "../payments/schedule_terms.js";
import { moneyCents, scopeItemPriceResult, scopeItemSelected } from "../proposals/scope.js";
import { sendOrganizationTransactionalEmail } from "../email/organization_outbound.js";
import { sendProjectSms } from "../comms/service.js";
import { hasRoutes, passingStops } from "./workflows/routes.js";
import { hasTextedBefore } from "../messaging/own_words.js";
import { DOCUMENT_SCHEMA_VERSION, DOCUMENT_SNAPSHOT_SCHEMA_VERSION, FMDocModel, type DocumentStatus } from "./schemas.js";
import {
  documentInstanceId,
  listDocumentSnapshots,
  listProjectDocuments,
  readDocumentInstance,
  readDocumentSnapshot,
  readDocumentTemplate,
  readDocumentTemplateVersion,
  readDocumentThemeVersion,
  recordDocumentEvent,
  saveDocumentInstance,
  saveDocumentSnapshot,
  findPublicDocumentSnapshot,
  listDocumentTemplates,
  readDocumentWorkflow,
  readDocumentWorkflowVersion,
  readDocumentFolderItem
} from "./storage.js";
import { valuesOf } from "../custom_fields/records.js";
import { jobDocuments } from "./variables/project-documents.js";
import { documentType, documentTypeIsPrivate, type DocumentTypeDefinition } from "./types/registry.js";
import { registerBuiltinDocumentWidgetResolvers, publicDocumentPortalUrl } from "./widgets/builtins.js";
import { registerVisualWidget } from "../visuals/widget.js";
import {
  resolveDocumentWidgetData,
  documentWidgetResolver,
  type DocumentWidgetServices,
  type WidgetResolveContext
} from "./widgets/registry.js";
import {
  collectSourceIds,
  resolveDocumentSource,
  rewriteSourceStrings,
  sourceIdFromString,
  DOCUMENT_SOURCES_PARAM_KEY
} from "./sources/registry.js";
import { registerBuiltinDocumentSources } from "./sources/builtins.js";
import { buildRenderHarnessHtml } from "./render.js";
import { renderDocumentFallbackPdf, renderDocumentPdf } from "./pdf.js";
import { noteExternalWork } from "../platform/external_work.js";
import { applyInvoiceOnSend, deriveAccountParams, documentPaymentTarget, persistAccountParams } from "./account.js";
import { applyDocumentInput, classifyTracedBindings, touchedParamKeys, tracedBindings } from "./inputs.js";
import { ensureDefaultDocumentAssets, ensureLibraryTemplate } from "./library-copies.js";
import { chosenThemeRef } from "./template-theme.js";
import { documentRequirementsStatus, documentSignatureRequirement, normalizeCustomerDocumentPresentation } from "./presentation.js";
import {
  DOCUMENT_CAPABILITIES,
  documentCapabilityEnabled,
  documentCapabilityState,
  documentOutputCapability,
  filterDocumentDefinitionByCapabilities,
  filterOutputDefinitionsByCapabilities,
  filterParamDefinitionsByCapabilities,
  publicDocumentCapabilityState,
  filterWorkflowByCapabilities,
  requireDocumentTypeEnabled
} from "./capability_policy.js";

registerBuiltinDocumentWidgetResolvers();
registerVisualWidget();
registerBuiltinDocumentSources();

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function nowIso() {
  return new Date().toISOString();
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T;
}

function compactObject(value: JsonObject) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => {
    if (entry === null || entry === undefined || entry === "") return false;
    if (Array.isArray(entry)) return entry.length > 0;
    if (typeof entry === "object") return Object.keys(asObject(entry)).length > 0;
    return true;
  }));
}

const STATUS_RANK: Record<string, number> = {
  draft: 0,
  needs_review: 0,
  issued: 1,
  sent: 2,
  viewed: 3,
  signed: 4,
  completed: 5,
  declined: 9,
  expired: 9,
  void: 9
};

function advanceStatus(current: unknown, next: DocumentStatus): DocumentStatus {
  const currentStatus = cleanText(current) || "draft";
  if (["declined", "expired", "void"].includes(currentStatus)) return currentStatus as DocumentStatus;
  const currentRank = STATUS_RANK[currentStatus] ?? 0;
  const nextRank = STATUS_RANK[next] ?? 0;
  return nextRank >= currentRank ? next : (currentStatus as DocumentStatus);
}

function isLockedSigned(documentValue: JsonObject) {
  return ["signed", "completed"].includes(cleanText(documentValue.status));
}

/** Keep the project-list projection small but sufficient for conditional app tabs. */
async function syncProjectSignatureRequirements(orgId: string, projectId: string) {
  const cleanedProjectId = cleanText(projectId);
  if (!cleanedProjectId) return null;
  const capabilityState = await documentCapabilityState(orgId);
  const documents = (await listProjectDocuments(orgId, cleanedProjectId).catch(() => []))
    .map((document): JsonObject => ({
      ...document,
      output_defs: filterOutputDefinitionsByCapabilities(asObject(document.output_defs), capabilityState)
    }));
  const actionable = documents.filter((document) => {
    const status = cleanText(document.status);
    if (["draft", "declined", "expired", "void", "signed", "completed"].includes(status)) return false;
    return Number(documentSignatureRequirement(document).pending_count || 0) > 0;
  });
  const projectDoc = await readDocument(orgId, "projects", cleanedProjectId).catch(() => null);
  if (!projectDoc) return null;
  const projectData = asObject(projectDoc.data);
  const projection = {
    required: actionable.length > 0,
    pending_count: actionable.reduce((sum, document) => sum + Number(documentSignatureRequirement(document).pending_count || 0), 0),
    document_count: actionable.length,
    document_ids: actionable.map((document) => cleanText(document.id)).filter(Boolean),
    updated_at: nowIso()
  };
  // Payment-aware companion projection: includes signed-but-unpaid documents,
  // which the signature badge intentionally drops once signing is done.
  const outstanding = documents
    .map((document) => ({ document, status: documentRequirementsStatus(document) }))
    .filter(({ document, status }) => {
      const docStatus = cleanText(document.status);
      if (["draft", "needs_review", "void", "declined", "expired"].includes(docStatus)) return false;
      return Number(status.pending_count || 0) > 0;
    });
  const workProjection = {
    document_count: outstanding.length,
    document_ids: outstanding.map(({ document }) => cleanText(document.id)).filter(Boolean),
    pending_customer_signatures: outstanding.reduce((sum, { status }) => sum + Number(status.pending_customer_signatures || 0), 0),
    pending_company_signatures: outstanding.reduce((sum, { status }) => sum + Number(status.pending_company_signatures || 0), 0),
    pending_payments: outstanding.reduce((sum, { status }) => sum + Number(status.pending_payments || 0), 0),
    waiting_on: [...new Set(outstanding.flatMap(({ status }) => (Array.isArray(status.waiting_on) ? status.waiting_on : [])))],
    updated_at: nowIso()
  };
  await upsertDocument(orgId, "projects", {
    id: cleanedProjectId,
    data: { ...projectData, signature_requirements: projection, work_requirements: workProjection },
    metadata: { ...asObject(projectDoc.metadata), source: "document_signature_projection" }
  }, { replace: true, mustExist: true });
  return projection;
}

function deliveryState(value: unknown) {
  const delivery = asObject(value);
  return {
    ...delivery,
    public_token: cleanText(delivery.public_token),
    sent_at: cleanText(delivery.sent_at),
    first_viewed_at: cleanText(delivery.first_viewed_at),
    last_viewed_at: cleanText(delivery.last_viewed_at),
    current_snapshot_id: cleanText(delivery.current_snapshot_id),
    send_count: Math.max(0, Math.round(Number(delivery.send_count || 0) || 0)),
    recipients: asArray(delivery.recipients).map(asObject)
  };
}

/**
 * Checkout variables for the pricing scope (spec 10.4). Callers pass
 * options.checkout = { payment_method, processing_fee_percent }; defaults are
 * { payment_method: null, processing_fee_percent: 3 } so card-fee formulas
 * always have a percent to work with.
 */
function normalizedCheckout(value: unknown): JsonObject {
  const checkout = asObject(value);
  const method = cleanText(checkout.payment_method || checkout.method).toLowerCase();
  const feeRaw = Number(checkout.processing_fee_percent);
  return {
    ...checkout,
    payment_method: method || null,
    processing_fee_percent: Number.isFinite(feeRaw) && checkout.processing_fee_percent !== null && cleanText(checkout.processing_fee_percent) !== "" ? feeRaw : 3
  };
}

/**
 * The `doc` pricing-scope entity: identity plus delivery timing so
 * expressions like days_since(doc.sent_at) and expiry hints resolve.
 */
function documentDocScope(documentValue: JsonObject): JsonObject {
  const delivery = deliveryState(documentValue.delivery);
  const metadata = asObject(documentValue.metadata);
  return {
    id: cleanText(documentValue.id),
    status: cleanText(documentValue.status),
    title: cleanText(documentValue.title),
    document_type: cleanText(documentValue.document_type),
    sent_at: delivery.sent_at,
    first_viewed_at: delivery.first_viewed_at,
    last_viewed_at: delivery.last_viewed_at,
    signed_at: cleanText((delivery as JsonObject).signed_at),
    // Expiry hints: instance metadata wins over anything the delivery carries.
    expires_at: cleanText(metadata.expires_at || asObject(documentValue.delivery).expires_at),
    valid_days: Number(metadata.valid_days || 0) || null
  };
}

// ---------------------------------------------------------------------------
// Widget services + scope data
// ---------------------------------------------------------------------------

function widgetServices(): DocumentWidgetServices {
  return {
    pricebook: {},
    payments: {
      listProjectObligations: async (orgId, projectId) => await listProjectObligations(orgId, projectId, { skipFlag: true }),
      listProjectPayments: async (orgId, projectId) => await listProjectPayments(orgId, projectId, { skipFlag: true })
    },
    media: {
      readMediaMetadata: async (orgId, mediaId) => await readMediaMetadata(orgId, mediaId),
      fileUrl: (orgId, mediaId, variant = "original") => (
        `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/file?variant=${encodeURIComponent(variant)}`
      ),
      readMediaFile: async (orgId, mediaId, variant = "original") => {
        const file = await readMediaFile(orgId, mediaId, variant);
        return { contentType: cleanText(file.contentType), bytes: file.bytes };
      }
    },
    platform: {
      readDocument: async (orgId, collection, documentId) => await readDocument(orgId, collection, documentId),
      listDocuments: async (orgId, collection) => await listDocuments(orgId, collection)
    }
  };
}

/**
 * Org branding for theme token resolution, mirroring how proposals read
 * presentation settings: organization manifest branding, layered with branch
 * branding and the branch `presentation_style` module.
 */
export async function organizationBranding(orgId: string, branchId = "default") {
  const org = await readOrganization(orgId).catch(() => ({} as JsonObject));
  // The org manifest rarely carries branding — real orgs store it on the
  // global document (data.branding), the same base layer invoices read.
  // Missing this layer made every theme fall back to the stock blue.
  const globalDoc = await readGlobal(orgId).catch(() => ({} as JsonObject));
  const globalBranding = asObject(asObject(asObject(globalDoc).data).branding);
  let branding: JsonObject = { ...globalBranding, colors: { ...asObject(globalBranding.colors) } };
  const orgBranding = asObject(asObject(org).branding);
  if (Object.keys(orgBranding).length) {
    branding = { ...branding, ...orgBranding, colors: { ...asObject(branding.colors), ...asObject(orgBranding.colors) } };
  }
  const branch = await readDocument(orgId, "branch", branchId || "default").catch(() => null);
  const branchBranding = asObject(asObject(asObject(branch).data).branding);
  if (Object.keys(branchBranding).length) {
    branding = { ...branding, ...branchBranding, colors: { ...asObject(branding.colors), ...asObject(branchBranding.colors) } };
  }
  const style = await readBranchModule(orgId, branchId || "default", "presentation_style").catch(() => null);
  const styleBranding = asObject(asObject(asObject(style).data).branding);
  if (Object.keys(styleBranding).length) {
    branding = { ...branding, ...styleBranding, colors: { ...asObject(branding.colors), ...asObject(styleBranding.colors) } };
  }
  return branding;
}

export async function documentScopeEntities(orgId: string, documentValue: JsonObject, params: JsonObject) {
  const projectId = cleanText(documentValue.project_id);
  const projectDoc = projectId ? await readDocument(orgId, "projects", projectId).catch(() => null) : null;
  const project: JsonObject = projectDoc ? { id: projectId, ...asObject(projectDoc.data) } : asObject(params.project);
  const paramCustomer = asObject(params.customer);
  const customer = Object.keys(paramCustomer).length
    ? paramCustomer
    : asObject(asArray(project.contacts).map(asObject).find((contact) => contact.primary === true) || asArray(project.contacts).map(asObject)[0]);
  const org = await readOrganization(orgId).catch(() => ({} as JsonObject));
  const orgRecord = asObject(org);
  // Real orgs keep branding (and the logo URL) on the global document, not
  // the manifest — layer both, manifest values winning where present.
  const globalDoc = await readGlobal(orgId).catch(() => ({} as JsonObject));
  const globalData = asObject(asObject(globalDoc).data);
  const globalBranding = asObject(globalData.branding);
  const manifestBranding = asObject(orgRecord.branding);
  const branding = {
    ...globalBranding,
    ...manifestBranding,
    colors: { ...asObject(globalBranding.colors), ...asObject(manifestBranding.colors) }
  };
  return {
    project,
    customer,
    org: {
      id: orgId,
      name: cleanText(orgRecord.name || globalData.company_name),
      ...Object.fromEntries(["phone", "email", "address", "website"].map((key) => [key, cleanText(asObject(globalData.contact)[key])])),
      branding,
      // Raw logo candidates carried through so resolveDocumentInstance can
      // produce org.logo_url (invoices read the same fields).
      logo_media_id: cleanText(orgRecord.logo_media_id || orgRecord.logoMediaId),
      logo_url: cleanText(orgRecord.logo_url || orgRecord.logoUrl || globalBranding.logo_node_url || globalBranding.logo),
      logo: orgRecord.logo ?? globalBranding.logo ?? null
    }
  };
}

// ---------------------------------------------------------------------------
// Theme font stacks — mirror of FMDocRenderer.fontStackFor. Theme font vars
// that hold bare family names ("Montserrat") are expanded to full fallback
// stacks so every render surface (portal, editor, PDF harness) degrades to the
// same system equivalents instead of the browser default.
// ---------------------------------------------------------------------------

const GENERIC_SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const GENERIC_SERIF = 'Georgia, "Times New Roman", Times, serif';

const FONT_STACKS: Record<string, string> = {
  montserrat: `"Montserrat", "Trebuchet MS", ${GENERIC_SANS}`,
  inter: `"Inter", "Segoe UI", ${GENERIC_SANS}`,
  roboto: `"Roboto", "Segoe UI", ${GENERIC_SANS}`,
  "open sans": `"Open Sans", "Segoe UI", ${GENERIC_SANS}`,
  lato: `"Lato", "Segoe UI", ${GENERIC_SANS}`,
  poppins: '"Poppins", "Century Gothic", "Segoe UI", Arial, sans-serif',
  "source sans 3": `"Source Sans 3", "Source Sans Pro", "Segoe UI", ${GENERIC_SANS}`,
  georgia: GENERIC_SERIF,
  serif: GENERIC_SERIF,
  "sans-serif": GENERIC_SANS
};

function expandFontStack(value: string) {
  const raw = cleanText(value);
  if (!raw || raw.includes(",") || raw.includes("var(")) return raw; // already a stack / token ref
  const bare = raw.replace(/^["']|["']$/g, "").trim();
  const stack = FONT_STACKS[bare.toLowerCase()];
  if (stack) return stack;
  if (/serif/i.test(bare) && !/sans/i.test(bare)) return `"${bare}", ${GENERIC_SERIF}`;
  return `"${bare}", ${GENERIC_SANS}`;
}

function expandThemeFontVars(vars: Record<string, string>) {
  const out: Record<string, string> = { ...vars };
  for (const name of Object.keys(out)) {
    if (name.startsWith("--fm-font-") || name === "--fm-body-font" || name === "--fm-display-font") {
      out[name] = expandFontStack(out[name] ?? "");
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Org logo + media URL resolution for resolved documents. Interactive renders
// get platform media file URLs (the editor/portal session can fetch them);
// static/PDF renders inline small images as data URIs, matching the
// widgets/builtins.ts behavior for doc.photo.
// ---------------------------------------------------------------------------

const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

function platformMediaFileUrl(orgId: string, mediaId: string, variant = "original") {
  return `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/file?variant=${encodeURIComponent(variant)}`;
}

async function mediaFileDataUri(orgId: string, mediaId: string, variant = "original") {
  try {
    const file = await readMediaFile(orgId, mediaId, variant);
    if (!file.bytes.length || file.bytes.length > MAX_INLINE_IMAGE_BYTES) return "";
    const contentType = cleanText(file.contentType);
    if (!contentType.startsWith("image/")) return "";
    return `data:${contentType};base64,${file.bytes.toString("base64")}`;
  } catch {
    return "";
  }
}

function logoMediaIdFrom(value: unknown) {
  if (typeof value === "string") return "";
  const source = asObject(value);
  return cleanText(source.media_id || source.mediaId || source.logo_media_id || source.logoMediaId);
}

function logoUrlFrom(value: unknown) {
  if (typeof value === "string") return cleanText(value);
  const source = asObject(value);
  return cleanText(source.src || source.url || source.original || source.file_url || source.fileUrl || source.logo_url || source.logoUrl);
}

/**
 * Resolve the org's logo to a URL usable by the document renderer, walking the
 * same candidate chain as proposals/invoices (layered branding first, then the
 * organization record). Static targets return a data URI so the Playwright
 * harness and frozen snapshots never depend on authenticated media routes.
 */
export async function organizationLogoUrl(orgId: string, branding: JsonObject, orgEntity: JsonObject, staticTarget: boolean) {
  const candidates: unknown[] = [
    { media_id: branding.logo_media_id || branding.logoMediaId },
    asObject(branding.logo_media || branding.logoMedia),
    // The canonical logo media slot (replaceSlot upload id) beats raw logo
    // strings: legacy branding often stores measure-internal relative paths
    // ("organizations/<org>/logo.png") that no renderer can load.
    { media_id: `organization_${orgId}_logo` },
    branding.logo,
    branding.logo_url,
    branding.logoUrl,
    branding.logo_node_url,
    branding.companyLogo,
    branding.brandLogo,
    { media_id: orgEntity.logo_media_id },
    orgEntity.logo,
    orgEntity.logo_url
  ];
  for (const candidate of candidates) {
    const mediaId = logoMediaIdFrom(candidate);
    if (mediaId) {
      if (staticTarget) {
        const dataUri = await mediaFileDataUri(orgId, mediaId);
        if (dataUri) return dataUri;
        continue;
      }
      // Interactive: only emit slot URLs whose media actually exists so a
      // missing slot falls through to the next candidate.
      const exists = await readMediaMetadata(orgId, mediaId).then(() => true).catch(() => false);
      if (exists) return platformMediaFileUrl(orgId, mediaId);
      continue;
    }
    const url = logoUrlFrom(candidate);
    if (!url) continue;
    if (/^data:image\//i.test(url)) return url;
    // Legacy measure-internal keys ("organizations/<org>/logo.png"): map to
    // the static route the portal uses; unreadable for PDF inlining, skip.
    if (!/^(https?:)?\//i.test(url)) {
      if (staticTarget) continue;
      return `/storage/measure/internal/${url.replace(/^\/+/, "")}`;
    }
    if (staticTarget) {
      // Platform media URLs can be re-read locally and inlined; anything the
      // harness cannot fetch without a session is skipped.
      const mediaMatch = url.match(/\/media\/([^/?]+)\//i);
      if (mediaMatch?.[1]) {
        const dataUri = await mediaFileDataUri(orgId, decodeURIComponent(mediaMatch[1]));
        if (dataUri) return dataUri;
      }
      if (/^https?:\/\//i.test(url)) return url;
      continue;
    }
    return url;
  }
  return "";
}

/**
 * Post-binding pass over resolved image nodes: {media_id, variant} refs from
 * the media picker get a concrete url (data URI for static/PDF renders) so
 * FMDocRenderer.resolveMediaUrl always has something loadable.
 */
export async function attachImageMediaUrls(orgId: string, definition: JsonObject, staticTarget: boolean) {
  const attachRef = async (ref: JsonObject) => {
    const mediaId = cleanText(ref.media_id || ref.mediaId || ref.id);
    if (mediaId && !cleanText(ref.url)) {
      const variant = cleanText(ref.variant) || "original";
      const dataUri = staticTarget ? await mediaFileDataUri(orgId, mediaId, variant) : "";
      ref.url = dataUri || platformMediaFileUrl(orgId, mediaId, variant);
    }
  };
  const visit = async (nodeValue: unknown): Promise<void> => {
    if (!nodeValue || typeof nodeValue !== "object" || Array.isArray(nodeValue)) return;
    const node = nodeValue as JsonObject;
    if (cleanText(node.type) === "image" && node.props && typeof node.props === "object" && !Array.isArray(node.props)) {
      const props = node.props as JsonObject;
      const media = props.media;
      if (media && typeof media === "object" && !Array.isArray(media)) {
        await attachRef(media as JsonObject);
      }
    }
    // Image fills (contracts §10): ANY node may carry style.fill =
    // { type: "image", media: { media_id } } — resolve the url exactly like an
    // image node's props.media so the renderer always has something loadable.
    if (node.style && typeof node.style === "object" && !Array.isArray(node.style)) {
      const fill = (node.style as JsonObject).fill;
      if (fill && typeof fill === "object" && !Array.isArray(fill) && cleanText((fill as JsonObject).type) === "image") {
        const fillMedia = (fill as JsonObject).media;
        if (fillMedia && typeof fillMedia === "object" && !Array.isArray(fillMedia)) {
          await attachRef(fillMedia as JsonObject);
        }
      }
    }
    for (const child of asArray(node.children)) await visit(child);
  };
  for (const page of asArray(definition.pages)) {
    for (const child of asArray(asObject(page).children)) await visit(child);
  }
  return definition;
}

export function typeDefinitionFor(documentTypeId: string): DocumentTypeDefinition {
  return documentType(documentTypeId) || {
    id: cleanText(documentTypeId).toLowerCase() || "generic",
    label: cleanText(documentTypeId) || "Document",
    icon: "fa-file-lines",
    param_schema: {},
    output_schema: {}
  };
}

// ---------------------------------------------------------------------------
// Param resolution (contract §3): explicit values → {{...}} interpolation
// against { project, customer, org } → template defaults → paramDefaultValue.
// ---------------------------------------------------------------------------

export function resolveDocumentParams(paramDefs: JsonObject, explicit: JsonObject, scope: JsonObject) {
  const params: JsonObject = {};
  const interpolationScope = {
    project: asObject(scope.project),
    customer: asObject(scope.customer),
    org: asObject(scope.org)
  };
  const resolveValue = (value: unknown): unknown => {
    if (typeof value === "string" && FMDocModel.hasInterpolation(value)) {
      return FMDocModel.interpolate(value, interpolationScope);
    }
    if (Array.isArray(value)) return value.map(resolveValue);
    if (value && typeof value === "object") {
      const out: JsonObject = {};
      for (const [key, entry] of Object.entries(value as JsonObject)) out[key] = resolveValue(entry);
      return out;
    }
    return value;
  };
  for (const [key, defValue] of Object.entries(paramDefs)) {
    const def = asObject(defValue);
    const provided = explicit[key];
    if (provided !== undefined && provided !== null && provided !== "") {
      params[key] = resolveValue(provided);
      continue;
    }
    const fallback = FMDocModel.paramDefaultValue(def);
    params[key] = typeof fallback === "string" && FMDocModel.hasInterpolation(fallback)
      ? resolveValue(fallback)
      : fallback;
  }
  // Preserve extra caller-supplied params that the schema does not declare.
  for (const [key, value] of Object.entries(explicit)) {
    if (!(key in params)) params[key] = resolveValue(value);
  }
  return params;
}

// ---------------------------------------------------------------------------
// Instance lifecycle
// ---------------------------------------------------------------------------

async function resolveTemplateForCreate(orgId: string, input: JsonObject, typeDef: DocumentTypeDefinition) {
  if (input.template_id === null || (typeof input.template_id === "string" && cleanText(input.template_id) === "")) {
    return { template: null, version: 0 };
  }
  const explicitTemplateId = cleanText(input.template_id);
  if (explicitTemplateId) {
    const template = await readDocumentTemplate(orgId, explicitTemplateId);
    const version = Number(input.template_version || template.current_version || 0);
    return { template, version };
  }
  const candidates = await listDocumentTemplates(orgId, { document_type: typeDef.id });
  const active = candidates.filter((template) => cleanText(template.status) === "active" && Number(template.current_version || 0) > 0);
  const preferred = active.find((template) => asObject(template.metadata).default_for_type === true)
    || active.find((template) => asObject(template.metadata).default === true)
    || active.find((template) => (typeDef.seeded_templates || []).includes(cleanText(template.id)))
    || active[0]
    || null;
  if (!preferred) return { template: null, version: 0 };
  return { template: preferred, version: Number(preferred.current_version || 0) };
}

/**
 * Workflow selection for a new instance: explicit workflow_id → the template's
 * metadata.default_workflow_id → the type's default_workflow_id. Passing
 * workflow_id: null opts out entirely. Instances pin the workflow version at
 * creation exactly like template_ref, so published workflow updates never
 * change in-flight documents.
 */
async function resolveWorkflowForCreate(orgId: string, input: JsonObject, template: JsonObject | null, typeDef: DocumentTypeDefinition) {
  if (Object.prototype.hasOwnProperty.call(input, "workflow_id") && (input.workflow_id === null || cleanText(input.workflow_id) === "")) {
    return { workflow_ref: null, workflow_state: null };
  }
  if (asObject(asObject(template).metadata).disable_default_workflow === true) {
    return { workflow_ref: null, workflow_state: null };
  }
  const workflowId = cleanText(input.workflow_id)
    || cleanText(asObject(asObject(template).metadata).default_workflow_id)
    || cleanText(typeDef.default_workflow_id);
  if (!workflowId) return { workflow_ref: null, workflow_state: null };
  const workflow = await readDocumentWorkflow(orgId, workflowId).catch(() => null);
  const version = Number(asObject(workflow).current_version || 0);
  if (!workflow || !version) return { workflow_ref: null, workflow_state: null };
  const workflowVersion = await readDocumentWorkflowVersion(orgId, workflowId, version).catch(() => null);
  const steps = asArray(asObject(asObject(workflowVersion).definition).steps).map(asObject);
  return {
    tags: documentTags(workflow.tags),
    workflow_ref: { workflow_id: workflowId, version },
    workflow_state: { current_step: cleanText(asObject(steps[0]).id), completed_steps: [] as string[] }
  };
}

/** JSON with object keys in order, so the same request written differently is the same text. */
function stableText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableText).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as JsonObject).filter(key => (value as JsonObject)[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableText((value as JsonObject)[key])}`).join(",")}}`;
  return value === undefined ? "null" : JSON.stringify(value);
}

/** What a create asked for: the same person sending the same request again is the same create. */
function createRequestFingerprint(projectId: string, input: JsonObject) {
  return createHash("sha256").update(stableText({ project_id: projectId, input })).digest("hex");
}

/**
 * A create that names its own id (a device made it: docs/architecture/offline.md, "Documents") can arrive twice,
 * when the first try was written and its answer was lost. The same person asking for the same thing gets the
 * document that is there; anything else is refused, never replaced.
 */
function repeatedDocumentCreate(existing: JsonObject, fingerprint: string, ctx: PlatformAuthContext, options: { departmentPermission?: string }) {
  const id = cleanText(existing.id);
  if (cleanText(existing.created_by_user_id) !== ctx.userId || !cleanText(existing.create_fingerprint) || cleanText(existing.create_fingerprint) !== fingerprint) {
    throw conflict("document_exists", "A document with this id already exists.", { document_id: id });
  }
  requireDocumentDepartmentAccess(ctx, existing, options.departmentPermission);
  const paramDefs = Object.fromEntries(Object.entries(asObject(existing.param_defs)).filter(([, definition]) => asObject(definition).disabled !== true));
  return { document: existing, missing_params: FMDocModel.missingRequiredParams(paramDefs, asObject(existing.params)) };
}

/**
 * A new document's style (GP-301): the one asked for (a copy of a document asks for its style); else its template's,
 * when one was chosen for that template (template-theme.ts); else the organization's style (settings.ts
 * readDefaultDocumentThemeId: what the document setup chose, or the platform's default before it has). Rendering lays
 * the pages out with the style (FMDocModel.applyThemeLayout), so a style needs no overrides of its own.
 */
async function newDocumentStyle(orgId: string, input: JsonObject, typeDef: DocumentTypeDefinition, template: JsonObject | null, definition: JsonObject): Promise<{ theme_ref: JsonObject | null; overrides: JsonObject[] }> {
  const asked = Object.keys(asObject(input.theme_ref)).length ? asObject(input.theme_ref) : null;
  const own = cleanText(asObject(definition.theme_ref).theme_id) ? asObject(definition.theme_ref) : null;
  const kept = own || (typeDef.default_theme_id ? { theme_id: typeDef.default_theme_id } : null);
  const chosen = asked || !template ? null : chosenThemeRef(template, definition);
  if (chosen) return { theme_ref: chosen, overrides: [] };
  const organizationThemeId = asked ? "" : cleanText(await readDefaultDocumentThemeId(orgId, typeDef.id).catch(() => null));
  const themeRef = asked || (organizationThemeId ? { theme_id: organizationThemeId } : kept);
  const themeId = cleanText(asObject(themeRef).theme_id);
  if (!template || !themeId || themeId === cleanText(own?.theme_id)) return { theme_ref: themeRef, overrides: [] };
  const theme = asObject(asObject(await readDocumentThemeVersion(orgId, themeId, Number(asObject(themeRef).version || 0) || undefined).catch(() => null)).definition);
  return { theme_ref: Object.keys(theme).length ? themeRef : (asked || kept), overrides: [] };
}

/**
 * options.repeatSafe (the two create routes): a create that names an id that exists is answered as above
 * instead of replacing the document. Callers inside the server that name an id keep their own rule
 * (createOnly, or replace).
 */
export async function createDocumentInstance(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext, options: { createOnly?: boolean; departmentPermission?: string; repeatSafe?: boolean } = {}): Promise<{ document: JsonObject; missing_params: string[] }> {
  const namedId = options.repeatSafe === true && cleanText(input.id) ? documentInstanceId(input) : "";
  const fingerprint = namedId ? createRequestFingerprint(projectId, input) : "";
  if (namedId) {
    const existing = await readDocumentInstance(orgId, namedId).catch(() => null);
    if (existing) return repeatedDocumentCreate(existing, fingerprint, ctx, options);
  }
  await ensureDefaultDocumentAssets(orgId).catch(() => null);
  // A template made only when asked for (a scope's own, the Operations scope of work) is copied on first use.
  if (cleanText(input.template_id)) await ensureLibraryTemplate(orgId, cleanText(input.template_id)).catch(() => null);
  const capabilityState = await documentCapabilityState(orgId);
  const typeDef = typeDefinitionFor(cleanText(input.document_type));
  requireDocumentTypeEnabled(capabilityState, typeDef.id);
  const { template, version } = await resolveTemplateForCreate(orgId, input, typeDef);
  // Public, so never a job's document: it is made in the Marketing tab (docs/architecture/marketing-suite.md).
  if (typeDef.apart || typeDefinitionFor(cleanText(asObject(template).document_type)).apart) throw badRequest("document_type_marketing", "Marketing is made in the Templates app's Marketing tab.");
  if (template) requireDocumentDepartmentAccess(ctx, template);
  const templateVersion = template && version ? await readDocumentTemplateVersion(orgId, cleanText(template.id), version) : null;
  const definition = filterDocumentDefinitionByCapabilities(asObject(asObject(templateVersion).definition), capabilityState);
  const paramDefs = filterParamDefinitionsByCapabilities({ ...typeDef.param_schema, ...asObject(definition.params) }, capabilityState);
  const rawOutputDefs = { ...typeDef.output_schema, ...asObject(asObject(asObject(templateVersion).definition).outputs) };
  const outputDefs = inferSignatureDefinitions(asObject(asObject(templateVersion).definition), { ...filterOutputDefinitionsByCapabilities(rawOutputDefs, capabilityState), ...signatureDefinitions(rawOutputDefs) });
  const id = documentInstanceId(input);
  const now = nowIso();
  const projectData = projectId ? asObject(asObject(await readDocument(orgId, "projects", projectId).catch(() => null)).data) : {};
  const scaffold: JsonObject = { project_id: projectId };
  const entities = await documentScopeEntities(orgId, scaffold, asObject(input.params));
  const params = await deriveAccountParams(orgId, { id, project_id: projectId, document_type: typeDef.id, param_defs: paramDefs }, resolveDocumentParams(paramDefs, asObject(input.params), entities), { creating: true });
  const missing = FMDocModel.missingRequiredParams(Object.fromEntries(Object.entries(paramDefs).filter(([, definition]) => asObject(definition).disabled !== true)), params);
  const workflow = await resolveWorkflowForCreate(orgId, input, template, typeDef);
  if (workflow.workflow_ref) {
    const version = await readDocumentWorkflowVersion(orgId, cleanText(workflow.workflow_ref.workflow_id), Number(workflow.workflow_ref.version));
    Object.assign(outputDefs, asObject(asObject(asObject(version).definition).contract).outputs || {});
    // What the proposal covers starts as the work the project already has, when its workflow asks (proposal-pieces.ts).
    // The documents app sends every param at its default, so the template's own default pieces count as none chosen.
    const sentPieces = asObject(input.params).scope_pieces;
    const untouched = sentPieces === undefined || (paramDefs.scope_pieces !== undefined && JSON.stringify(sentPieces) === JSON.stringify(FMDocModel.paramDefaultValue(asObject(paramDefs.scope_pieces))));
    if (untouched && projectId) {
      const { prefillScopePieces } = await import("./proposal-pieces.js");
      const pieces = await prefillScopePieces(orgId, projectId, asObject(version).definition).catch(() => null);
      if (pieces) params.scope_pieces = pieces;
    }
  }
  const templateMetadata = asObject(asObject(template).metadata);
  const inputMetadata = asObject(input.metadata);
  const customerPresentation = normalizeCustomerDocumentPresentation(
    {
      ...asObject(templateMetadata.customer_presentation),
      ...asObject(inputMetadata.customer_presentation)
    },
    typeDef.id
  );
  const style = await newDocumentStyle(orgId, input, typeDef, template, definition);
  const data: JsonObject = {
    schema_version: DOCUMENT_SCHEMA_VERSION,
    id,
    organization_id: orgId,
    branch_id: cleanText(projectData.branch_id || ctx.branchId || "default") || "default",
    project_id: projectId,
    document_type: typeDef.id,
    department_ids: input.department_ids ?? asObject(template).department_ids ?? [],
    department_access: input.department_access ?? asObject(template).department_access ?? "shared",
    tags: documentTags([...asArray(asObject(template).tags), ...asArray(asObject(workflow).tags), ...asArray(input.tags)]),
    title: cleanText(input.title || asObject(template).name || projectData.title || typeDef.label) || typeDef.label,
    template_ref: template ? { template_id: cleanText(template.id), version } : null,
    // Pinned: the theme version and branding current now (style-pins.ts); later changes reach it only when chosen.
    // A version is kept only when asked for (a copy of a document); a template's or the organization's theme is
    // pinned at its newest.
    ...await documentStylePins(orgId, { theme_ref: Object.keys(asObject(input.theme_ref)).length ? style.theme_ref : (style.theme_ref ? { theme_id: cleanText(asObject(style.theme_ref).theme_id) } : null), branding_ref: input.branding_ref, document_type: typeDef.id, branch_id: cleanText(projectData.branch_id || ctx.branchId || "default") || "default" }),
    theme_overrides: asObject(input.theme_overrides),
    contact_ids: asArray(input.contact_ids).map(cleanText).filter(Boolean),
    params,
    param_defs: paramDefs,
    output_defs: outputDefs,
    workflow_ref: workflow.workflow_ref,
    workflow_state: workflow.workflow_state,
    overrides: style.overrides,
    outputs: {},
    status: "draft" as DocumentStatus,
    delivery: {},
    pdf: {},
    source: "generated",
    metadata: {
      ...inputMetadata,
      customer_presentation: customerPresentation
    },
    created_by_user_id: ctx.userId,
    updated_by_user_id: ctx.userId,
    created_at: now,
    updated_at: now,
    ...(fingerprint ? { create_fingerprint: fingerprint } : {})
  };
  requireDocumentDepartmentAccess(ctx, data, options.departmentPermission);
  const program = asObject(definition.program);
  let renderedModule: { id: string; publication: import("../platform/publication/contracts.js").PublicationContext } | undefined;
  if (program.enabled === true) {
    if (!program.moduleId || !program.moduleVersion) throw badRequest("document_program_unpublished", "Publish this design's custom behavior before creating a document.");
    if (missing.length) throw badRequest("document_program_inputs_required", "Complete the required document inputs before evaluating custom behavior.", { missing_params: missing });
    const modules = await import("./modules/service.js");
    const { userPublicationContext } = await import("../platform/publication/context.js");
    const { initializePublication } = await import("../platform/publication/bootstrap.js");
    initializePublication();
    const publication = userPublicationContext(ctx, { projectId, executionKind: "module" });
    const instance = await modules.createModuleInstance(publication, { moduleId: String(program.moduleId), version: String(program.moduleVersion), projectId, inputs: params }, `document_${id}`);
    await modules.evaluateModuleInstance(publication, instance.id, { expectedRevision: instance.revision });
    renderedModule = { id: instance.id, publication };
  }
  let document: JsonObject;
  try {
    // A named id is written only if it is still free: two tries of one create at the same moment make one document.
    document = await saveDocumentInstance(orgId, id, data, { createOnly: options.createOnly === true || Boolean(namedId) });
  } catch (error) {
    if (!namedId || (error as { code?: string })?.code !== "document_exists") throw error;
    return repeatedDocumentCreate(await readDocumentInstance(orgId, namedId), fingerprint, ctx, options);
  }
  // Published to the work engine, so a scope can move on when a document (a proposal, say) is made for the project.
  await recordDocumentEvent(orgId, document, "document.created", { project_id: projectId }, ctx);
  await syncProjectSignatureRequirements(orgId, projectId).catch(() => null);
  if (renderedModule) {
    const modules = await import("./modules/service.js");
    const result = await modules.materializeModuleDocument(renderedModule.publication, renderedModule.id, { documentId: id, expectedDocumentRevision: Number(document.revision) });
    return { document: result.document, missing_params: missing };
  }
  return { document, missing_params: missing };
}

/**
 * Draft re-template (rail card variant flows): resolve patch.template_ref /
 * patch.workflow_ref against published assets and return the field updates to
 * merge into the instance. Rules:
 *   - drafts only (anything issued/sent/signed conflicts);
 *   - the target template/workflow must exist with a published version
 *     (version defaults to current);
 *   - the new template definition's params/outputs MERGE into the instance's
 *     param_defs/output_defs (template wins over stale defs); existing param
 *     VALUES are untouched;
 *   - workflow_state resets current_step to the new workflow's first step and
 *     prunes completed_steps to steps that still exist.
 */
async function resolveRetemplatePatch(orgId: string, current: JsonObject, patch: JsonObject): Promise<JsonObject> {
  const wantsTemplate = Object.prototype.hasOwnProperty.call(patch, "template_ref");
  const wantsWorkflow = Object.prototype.hasOwnProperty.call(patch, "workflow_ref");
  if (!wantsTemplate && !wantsWorkflow) return {};
  const status = cleanText(current.status) || "draft";
  if (status !== "draft") {
    throw conflict("document_not_draft", "Only draft documents can switch templates or workflows.");
  }
  const updates: JsonObject = {};
  if (wantsTemplate) {
    const ref = asObject(patch.template_ref);
    const templateId = cleanText(ref.template_id);
    if (!templateId) throw badRequest("document_template_ref_invalid", "template_ref.template_id is required.");
    const template = await readDocumentTemplate(orgId, templateId); // 404s when missing
    const version = Number(ref.version || 0) || Number(template.current_version || 0);
    const templateVersion = version
      ? await readDocumentTemplateVersion(orgId, templateId, version).catch(() => null)
      : null;
    if (!templateVersion) {
      throw badRequest("document_template_version_not_found", `Template '${templateId}' has no published version${Number(ref.version || 0) ? ` ${ref.version}` : ""}.`);
    }
    const definition = asObject(asObject(templateVersion).definition);
    const typeDef = typeDefinitionFor(cleanText(current.document_type));
    updates.tags = documentTags([...asArray(current.tags), ...asArray(template.tags), ...asArray(patch.tags)]);
    updates.template_ref = { template_id: templateId, version: Number(asObject(templateVersion).version || version) };
    updates.param_defs = { ...typeDef.param_schema, ...asObject(current.param_defs), ...asObject(definition.params) };
    updates.output_defs = { ...typeDef.output_schema, ...asObject(current.output_defs), ...asObject(definition.outputs) };
    // Applying a template to an existing draft must also apply defaults for
    // params the draft does not already carry. This is especially important
    // for payment_schedule: the definition alone renders an empty widget.
    const explicitParams = { ...asObject(current.params), ...asObject(patch.params) };
    const entities = await documentScopeEntities(orgId, current, explicitParams);
    updates.params = resolveDocumentParams(asObject(updates.param_defs), explicitParams, entities);
  }
  if (wantsWorkflow) {
    const ref = asObject(patch.workflow_ref);
    const workflowId = cleanText(ref.workflow_id);
    if (!workflowId) throw badRequest("document_workflow_ref_invalid", "workflow_ref.workflow_id is required.");
    const workflow = await readDocumentWorkflow(orgId, workflowId); // 404s when missing
    const version = Number(ref.version || 0) || Number(workflow.current_version || 0);
    const workflowVersion = version
      ? await readDocumentWorkflowVersion(orgId, workflowId, version).catch(() => null)
      : null;
    if (!workflowVersion) {
      throw badRequest("document_workflow_version_not_found", `Workflow '${workflowId}' has no published version${Number(ref.version || 0) ? ` ${ref.version}` : ""}.`);
    }
    const steps = asArray(asObject(asObject(workflowVersion).definition).steps).map(asObject);
    const stepIds = steps.map((step) => cleanText(step.id)).filter(Boolean);
    const previous = normalizedWorkflowState(current);
    updates.tags = documentTags([...asArray(updates.tags || current.tags), ...asArray(workflow.tags), ...asArray(patch.tags)]);
    updates.workflow_ref = { workflow_id: workflowId, version: Number(asObject(workflowVersion).version || version) };
    updates.workflow_state = {
      current_step: stepIds[0] || "",
      completed_steps: previous.completed_steps.filter((id) => stepIds.includes(id)),
      // The run of the workflow left behind stays named, so the next save abandons it and starts the new one (flows phase 4).
      ...(previous.run_id ? { run_id: previous.run_id } : {})
    };
  }
  return updates;
}

export async function patchDocumentInstance(orgId: string, documentId: string, patch: JsonObject, ctx: PlatformAuthContext) {
  return withDocumentChange({ cut: "edit", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => patchDocumentInstanceLocked(orgId, documentId, patch, ctx)));
}
async function patchDocumentInstanceLocked(orgId: string, documentId: string, patch: JsonObject, ctx: PlatformAuthContext) {
  const current = await readDocumentInstance(orgId, documentId);
  requireDocumentDepartmentAccess(ctx, current);
  requireDocumentDepartmentAccess(ctx, { ...current, ...patch });
  if (asObject(patch.template_ref).template_id) requireDocumentDepartmentAccess(ctx, await readDocumentTemplate(orgId, cleanText(asObject(patch.template_ref).template_id)));
  const expectedRevision = Number(patch.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(current.revision || 0)) {
    throw conflict("document_revision_conflict", "Document revision does not match.");
  }
  const statusPatch = cleanText(patch.status);
  const contentKeys = ["tags", "params", "overrides", "title", "theme_ref", "theme_overrides", "contact_ids"];
  // style_update: move the document to its theme's newest version and the current branding (an explicit choice,
  // style-pins.ts); nothing else ever moves a document's pins.
  const restyle = patch.style_update === true;
  const editsContent = restyle || contentKeys.some((key) => Object.prototype.hasOwnProperty.call(patch, key));
  if (editsContent || patch.template_ref || patch.workflow_ref || patch.metadata) await assertSigningEditable(orgId, documentId);
  if (editsContent && isLockedSigned(current)) {
    throw conflict("document_locked_signed", "Signed documents cannot be edited. Amend with a change order instead.");
  }
  if (cleanText(asObject(current.module_ref).execution_id) && (restyle || ["params", "overrides", "template_ref", "workflow_ref", "theme_ref", "theme_overrides"].some(key => Object.prototype.hasOwnProperty.call(patch, key)))) {
    throw conflict("document_module_owned", "Update the module inputs, evaluate, and explicitly attach the new result to this draft.");
  }
  const retemplate = await resolveRetemplatePatch(orgId, current, patch);
  // Attach a standalone document to a project (doc-first flows). One-way:
  // documents already scoped to a project never move between projects here.
  const attach: JsonObject = {};
  const attachProjectId = cleanText(patch.project_id);
  if (attachProjectId && attachProjectId !== cleanText(current.project_id)) {
    if (cleanText(current.project_id)) {
      throw conflict("document_already_attached", "This document already belongs to a project.");
    }
    const projectData = asObject(asObject(await readDocument(orgId, "projects", attachProjectId)).data);
    attach.project_id = attachProjectId;
    attach.branch_id = cleanText(projectData.branch_id || current.branch_id || "default") || "default";
  }
  const data: JsonObject = {
    ...current,
    ...(patch.department_ids !== undefined ? { department_ids: patch.department_ids } : {}),
    ...(patch.department_access !== undefined ? { department_access: patch.department_access } : {}),
    ...(patch.tags !== undefined ? { tags: documentTags(patch.tags) } : {}),
    ...attach,
    title: Object.prototype.hasOwnProperty.call(patch, "title") ? cleanText(patch.title) || cleanText(current.title) : current.title,
    params: Object.prototype.hasOwnProperty.call(patch, "params") ? { ...asObject(current.params), ...asObject(patch.params) } : current.params,
    // Every override item has an id, so edits to different items merge (FMDocModel.withOverrideIds).
    overrides: Object.prototype.hasOwnProperty.call(patch, "overrides") ? FMDocModel.withOverrideIds(asArray(patch.overrides).map(asObject)) : current.overrides,
    // Choosing a theme pins the version chosen (or the theme's newest when none is named).
    theme_ref: restyle
      ? await pinThemeRef(orgId, newestOf(Object.prototype.hasOwnProperty.call(patch, "theme_ref") ? patch.theme_ref : current.theme_ref), cleanText(current.document_type))
      : Object.prototype.hasOwnProperty.call(patch, "theme_ref") ? await pinThemeRef(orgId, patch.theme_ref, cleanText(current.document_type)) : current.theme_ref,
    theme_overrides: Object.prototype.hasOwnProperty.call(patch, "theme_overrides") ? asObject(patch.theme_overrides) : current.theme_overrides,
    contact_ids: Object.prototype.hasOwnProperty.call(patch, "contact_ids") ? asArray(patch.contact_ids).map(cleanText).filter(Boolean) : current.contact_ids,
    metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) },
    ...retemplate,
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  };
  // Branding is pinned per branch: a document that moves branch (attached to a project), or is restyled, takes the
  // branding current now. A document made before pins existed gets one with its first choice of style.
  if (restyle || attach.branch_id !== undefined && attach.branch_id !== cleanText(current.branch_id) || (Object.prototype.hasOwnProperty.call(patch, "theme_ref") && !Object.keys(asObject(current.branding_ref)).length)) {
    data.branding_ref = await pinBranding(orgId, cleanText(data.branch_id) || "default");
  }
  // The stored PDF of a document not delivered yet is of before this edit: forgotten, so every viewer draws the
  // document as it is and the next PDF is made new. (An upload's file has no snapshot and stays.)
  const storedPdfSnapshot = cleanText(asObject(current.pdf).latest_snapshot_id);
  if ((editsContent || Object.keys(retemplate).length) && storedPdfSnapshot) {
    const snapshot = await readDocumentSnapshot(orgId, storedPdfSnapshot).catch(() => null);
    if (snapshot && !snapshotDelivered(current, snapshot)) data.pdf = {};
  }
  if (statusPatch && ["declined", "expired"].includes(statusPatch)) {
    data.status = statusPatch;
  }
  if (editsContent && !cleanText(asObject(current.module_ref).execution_id)) {
    const working = FMDocModel.applyOverrides(await templateDefinitionFor(orgId, data), asArray(data.overrides));
    data.output_defs = inferSignatureDefinitions(asObject(working.document), asObject(data.output_defs));
  }
  let document = await saveDocumentInstance(orgId, documentId, data, { expectedRevision: expectedRevision || undefined });
  if (statusPatch === "declined") await recordDocumentEvent(orgId, document, "document.declined", {}, ctx);
  // Voiding always goes through the full cancellation path (token revocation
  // + cancellation record + event) — never a bare status flip.
  if (statusPatch === "void") document = await voidDocumentInstance(orgId, documentId, ctx, asObject(patch.cancellation));
  await syncProjectSignatureRequirements(orgId, cleanText(document.project_id)).catch(() => null);
  return document;
}

/**
 * One edit made on the document as sent (docs/architecture/document-as-sent-editing.md):
 *  - writes: values typed into the rendered document. Each names the data path
 *    a traced resolution gave the value and the text typed; only paths this
 *    document shows as inputs are accepted, the text is parsed the way the
 *    value is formatted, and a data rule may store it (a line amount is
 *    stored as its unit price).
 *  - text: { node_id, blocks | null, base } replaces the document's text
 *    override of one template text node (blocks from
 *    FMDocModel.boundBlocksToTemplate, base the template text's fingerprint);
 *    null removes it so the template's text shows again.
 * Both are saved together through patchDocumentInstance, like every other
 * document edit, as one document revision. Returns the document and its fresh
 * traced resolution, where everything derived from the values (line amounts,
 * totals) is recomputed.
 */
export async function editDocumentAsSent(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const current = await readDocumentInstance(orgId, documentId);
  requireDocumentDepartmentAccess(ctx, current);
  const expectedRevision = Number(input.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(current.revision || 0)) {
    throw conflict("document_revision_conflict", "Document revision does not match.");
  }
  const writes = asArray(input.writes).map(asObject);
  const text = asObject(input.text);
  const textNodeId = cleanText(text.node_id);
  if (!writes.length && !textNodeId) throw badRequest("document_edit_missing", "Nothing to save.");
  const traced = await resolveDocumentInstance(orgId, current, { trace: true });
  // The lines a library widget shows are the document's own too.
  const bindings = tracedBindings({ definition: traced.resolved_definition, widgets: traced.widget_data });
  const params = cloneJson(asObject(current.params));
  const paths: string[] = [];
  for (const write of writes) {
    const path = cleanText(write.path);
    const binding = bindings.get(path);
    if (!binding || binding.kind !== "input") {
      throw conflict("document_input_not_writable", "That value is not an input of this document.", { path, kind: binding ? binding.kind : null });
    }
    const parsed = FMDocModel.parseBoundInput(write.text ?? write.value, binding);
    if (!parsed.ok) throw badRequest("document_input_invalid", "Type a number.", { path });
    applyDocumentInput(params, path, parsed.value);
    paths.push(path);
  }
  const patch: JsonObject = { expected_revision: Number(current.revision || 0) || undefined };
  if (paths.length) patch.params = Object.fromEntries(touchedParamKeys(paths).map(key => [key, params[key]]));
  if (textNodeId) {
    let editable = false;
    FMDocModel.walkNodes(traced.resolved_definition, (node) => { if (cleanText(node.id) === textNodeId && node.as_sent) editable = true; });
    if (!editable) throw conflict("document_text_not_editable", "That text is made from the document's data; change the data instead.", { node_id: textNodeId });
    const isTextOp = (op: JsonObject) => cleanText(op.op) === "node.set" && cleanText(op.node_id) === textNodeId && (cleanText(op.prop) === "props.blocks" || cleanText(op.prop).startsWith("props.blocks."));
    const kept = asArray(current.overrides).map(asObject).filter(op => !isTextOp(op));
    // Appended last, so it applies after any node.insert that created the node.
    patch.overrides = Array.isArray(text.blocks)
      ? [...kept, { op: "node.set", node_id: textNodeId, prop: "props.blocks", value: text.blocks, ...(cleanText(text.base) ? { base: cleanText(text.base) } : {}), source: "as_sent" }]
      : kept;
  }
  const document = await withDocumentChange({ cut: "manual_edit", documentId, userId: ctx.userId }, () => patchDocumentInstance(orgId, documentId, patch, ctx));
  const resolved = await resolveDocumentInstance(orgId, document, { trace: true });
  return { document, resolved };
}

/**
 * Editing as sent: mark the text nodes an override can address with
 * as_sent = { fingerprint, edited, conflict }. fingerprint is the template
 * node's own text; an as-sent text override records it as base, and when the
 * template's text changes later the override is kept and flagged (conflict)
 * instead of silently winning or being dropped.
 */
function annotateAsSentNodes(resolvedDefinition: JsonObject, templateDefinition: JsonObject, overrides: unknown[]) {
  const templateText = new Map<string, string>();
  FMDocModel.walkNodes(templateDefinition, (node) => {
    if (cleanText(node.type) === "text" && cleanText(node.id)) templateText.set(cleanText(node.id), FMDocModel.fingerprint(asArray(asObject(node.props).blocks)));
  });
  const textOps = new Map<string, JsonObject>();
  for (const op of overrides.map(asObject)) {
    if (cleanText(op.op) === "node.set" && cleanText(op.prop) === "props.blocks" && cleanText(op.node_id)) textOps.set(cleanText(op.node_id), op);
  }
  FMDocModel.walkNodes(resolvedDefinition, (node) => {
    if (cleanText(node.type) !== "text" || node.generated === true || !cleanText(node.id)) return;
    const id = cleanText(node.id);
    const fingerprint = templateText.get(id) || null;
    const op = textOps.get(id);
    const base = cleanText(op?.base);
    node.as_sent = { fingerprint, edited: Boolean(op), conflict: Boolean(op && base && fingerprint && base !== fingerprint) };
  });
}

/** Revoke every live public token minted for this document's snapshots so
 *  old links stop resolving. The original token is kept for audit. */
/** The fields a restore writes back: what the document says, never its delivery, responses or status. */
export const RESTORABLE_DOCUMENT_FIELDS = ["title", "params", "overrides", "theme_ref", "branding_ref", "theme_overrides", "contact_ids", "tags"];

/** Put an earlier version's content back, replacing (not merging) each restorable field, under the same locks as an edit. */
export async function restoreDocumentInstanceContent(orgId: string, documentId: string, content: JsonObject, ctx: PlatformAuthContext) {
  return withSigningLock(orgId, documentId, async () => {
    const current = await readDocumentInstance(orgId, documentId);
    requireDocumentDepartmentAccess(ctx, current);
    await assertSigningEditable(orgId, documentId);
    if (isLockedSigned(current)) throw conflict("document_locked_signed", "Signed documents cannot be edited. Amend with a change order instead.");
    if (cleanText(asObject(current.module_ref).execution_id)) throw conflict("document_module_owned", "Update the module inputs, evaluate, and explicitly attach the new result to this draft.");
    const data: JsonObject = { ...current, updated_by_user_id: ctx.userId, updated_at: nowIso() };
    for (const key of RESTORABLE_DOCUMENT_FIELDS) {
      if (content[key] === undefined) delete data[key];
      else data[key] = cloneJson(content[key]);
    }
    const working = FMDocModel.applyOverrides(await templateDefinitionFor(orgId, data), asArray(data.overrides));
    data.output_defs = inferSignatureDefinitions(asObject(working.document), asObject(data.output_defs));
    return await saveDocumentInstance(orgId, documentId, data, { expectedRevision: Number(current.revision || 0) || undefined });
  });
}

async function revokeDocumentSnapshotTokens(orgId: string, documentId: string) {
  const snapshots = await listDocumentSnapshots(orgId, documentId).catch(() => []);
  for (const snapshot of snapshots) {
    const token = cleanText(snapshot.public_token);
    if (!token) continue;
    await saveDocumentSnapshot(orgId, cleanText(snapshot.id), {
      ...snapshot,
      public_token: "",
      revoked_public_token: token,
      updated_at: nowIso()
    }).catch(() => null);
  }
}

export async function voidDocumentInstance(
  orgId: string,
  documentId: string,
  ctx: PlatformAuthContext,
  input: JsonObject = {}
) {
  return withDocumentChange({ cut: "void", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => voidDocumentInstanceLocked(orgId, documentId, ctx, input)));
}
async function voidDocumentInstanceLocked(orgId: string, documentId: string, ctx: PlatformAuthContext, input: JsonObject) {
  await revokeSigningPackages(orgId, documentId, "void");
  const current = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, current);
  const metadataDefaults = asObject(asObject(current.metadata).cancellation_defaults);
  const visibility = cleanText(input.customer_visibility)
    || cleanText(metadataDefaults.customer_visibility)
    || "visible";
  const document = await saveDocumentInstance(orgId, documentId, {
    ...current,
    status: "void",
    delivery: { ...deliveryState(current.delivery), public_token: "" },
    cancellation: compactObject({
      canceled_at: nowIso(),
      canceled_by_user_id: ctx.userId,
      reason: cleanText(input.reason),
      customer_visibility: visibility === "hidden" ? "hidden" : "visible"
    }),
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  });
  await revokeDocumentSnapshotTokens(orgId, documentId);
  await recordDocumentEvent(orgId, document, "document.voided", {
    reason: cleanText(input.reason),
    customer_visibility: visibility === "hidden" ? "hidden" : "visible"
  }, ctx);
  await syncProjectSignatureRequirements(orgId, cleanText(document.project_id)).catch(() => null);
  return document;
}

/**
 * Field-level edits for UPLOADED documents only: paper uploads may reshape
 * their own field contract (free-form uploads start with none), so param/
 * output DEFINITIONS are editable here — generated documents never allow that.
 */
export async function updateUploadedDocumentFields(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  return withDocumentChange({ cut: "edit", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => updateUploadedDocumentFieldsLocked(orgId, documentId, input, ctx)));
}
async function updateUploadedDocumentFieldsLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  await assertSigningEditable(orgId, documentId);
  const current = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, current);
  if (isLockedSigned(current)) throw conflict("document_locked_signed", "Signed uploads cannot be edited.");
  if (cleanText(current.source) !== "uploaded") {
    throw badRequest("document_not_uploaded", "Only uploaded documents can edit their field definitions.");
  }
  const document = await saveDocumentInstance(orgId, documentId, {
    ...current,
    ...(Object.prototype.hasOwnProperty.call(input, "title") && cleanText(input.title) ? { title: cleanText(input.title) } : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "param_defs") ? { param_defs: asObject(input.param_defs) } : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "output_defs") ? { output_defs: asObject(input.output_defs) } : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "params") ? { params: { ...asObject(current.params), ...asObject(input.params) } } : {}),
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  });
  return document;
}

/**
 * Human review sign-off for a paper upload. Applies any final field edits,
 * then re-records the confirmed outputs THROUGH recordDocumentOutput so the
 * standard machinery runs: document.signed fires, receivables mint, scope
 * triggers complete — identical to a signature captured on any other surface.
 * An unsigned upload advances to `issued` (a live document that can still be
 * sent for signature later).
 */
export async function confirmUploadedDocument(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const document = await withDocumentChange({ cut: "upload", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => confirmUploadedDocumentLocked(orgId, documentId, input, ctx)));
  await (await import("./signing/service.js")).drainSigningOutbox();
  return document;
}
async function confirmUploadedDocumentLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const current = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, current);
  if (cleanText(current.source) !== "uploaded") {
    throw badRequest("document_not_uploaded", "Only uploaded documents can be confirmed from review.");
  }
  if (["void", "declined", "expired"].includes(cleanText(current.status))) {
    throw conflict("document_not_active", "This document is no longer active.");
  }
  let document = await updateUploadedDocumentFields(orgId, documentId, {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.param_defs !== undefined ? { param_defs: input.param_defs } : {}),
    ...(input.output_defs !== undefined ? { output_defs: input.output_defs } : {}),
    ...(input.params !== undefined ? { params: input.params } : {})
  }, ctx);

  // Reviewer verdicts: explicit null removes a mis-detected output (e.g. the
  // agent thought it was signed and the reviewer says it is not).
  const supplied = asObject(input.outputs);
  const removals = Object.entries(supplied).filter(([, value]) => value === null).map(([key]) => key);
  if (removals.length) {
    const outputs = { ...asObject(document.outputs) };
    for (const key of removals) delete outputs[key];
    document = await saveDocumentInstance(orgId, documentId, { ...document, outputs, updated_at: nowIso() });
  }

  // Re-record every confirmed output through the standard path.
  const outputDefs = asObject(document.output_defs);
  const stored = asObject(document.outputs);
  const keys = [...new Set([...Object.keys(stored), ...Object.keys(supplied)])]
    .filter((key) => !removals.includes(key) && Object.keys(asObject(outputDefs[key])).length);
  for (const key of keys) {
    const value = supplied[key] !== undefined ? supplied[key] : stored[key];
    if (!FMDocModel.outputValueSatisfies(asObject(outputDefs[key]), value)) continue;
    if (asObject(outputDefs[key]).type === "signature") continue;
    const result = await recordDocumentOutput(orgId, documentId, key, {
      value,
      evidence: { capture_mode: "imported", method: "uploaded_scan", witnessed_by_user_id: ctx.userId }
    }, {}, ctx, { surface: "internal" });
    document = result.document;
  }
  const signatures = Object.fromEntries(keys.filter(key => asObject(outputDefs[key]).type === "signature").map(key => [key, supplied[key] !== undefined ? supplied[key] : stored[key]]).filter(([key, value]) => FMDocModel.outputValueSatisfies(asObject(outputDefs[String(key)]), value)));
  if (Object.keys(signatures).length) document = await (await import("./signing/service.js")).importSigningEvidence(orgId, documentId, signatures, ctx, input.attest_original_signatures === true);

  if (cleanText(document.status) === "needs_review") {
    document = await saveDocumentInstance(orgId, documentId, {
      ...document,
      status: "issued",
      updated_by_user_id: ctx.userId,
      updated_at: nowIso()
    });
  }
  document = await saveDocumentInstance(orgId, documentId, {
    ...document,
    metadata: {
      ...asObject(document.metadata),
      upload_review: { confirmed_at: nowIso(), confirmed_by_user_id: ctx.userId }
    },
    updated_at: nowIso()
  });
  await recordDocumentEvent(orgId, document, "document.upload.confirmed", {
    output_keys: keys,
    removed_output_keys: removals
  }, ctx);
  await syncProjectSignatureRequirements(orgId, cleanText(document.project_id)).catch(() => null);
  return document;
}

export async function issueDocument(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  return withDocumentChange({ cut: "issue", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => issueDocumentLocked(orgId, documentId, input, ctx)));
}
async function issueDocumentLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  await assertSigningEditable(orgId, documentId);
  const current = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, current);
  const expectedRevision = Number(input.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(current.revision || 0)) {
    throw conflict("document_revision_conflict", "Document revision does not match.");
  }
  const paramDefs = asObject(current.param_defs);
  const entities = await documentScopeEntities(orgId, current, asObject(current.params));
  const params = resolveDocumentParams(paramDefs, { ...asObject(current.params), ...asObject(input.params) }, entities);
  const missing = FMDocModel.missingRequiredParams(Object.fromEntries(Object.entries(paramDefs).filter(([, definition]) => asObject(definition).disabled !== true)), params);
  const canIssue = missing.length === 0;
  const document = await saveDocumentInstance(orgId, documentId, {
    ...current,
    params,
    status: canIssue ? advanceStatus(current.status, "issued") : current.status,
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  });
  if (canIssue) await recordDocumentEvent(orgId, document, "document.issued", {}, ctx);
  await syncProjectSignatureRequirements(orgId, cleanText(document.project_id)).catch(() => null);
  return { document, missing_params: missing };
}

/**
 * Entry point for the `documents.issue.v1` work automation. Creates the
 * instance, runs param resolution, and (params permitting) issues it and
 * optionally creates the portal snapshot. Idempotent per the automation's
 * idempotency key so event redelivery never duplicates documents.
 */
export async function issueDocumentFromAutomation(orgId: string, input: {
  document_type?: string;
  template_id?: string;
  workflow_id?: string | null;
  project_id: string;
  params?: JsonObject;
  deliver?: "portal" | "email" | "none";
  title?: string;
  assign_fill_to?: string;
  customer_presentation?: JsonObject;
  recipients?: JsonObject[];
  consent_contact?: string;
  source?: JsonObject;
}) {
  const source = asObject(input.source);
  const idempotencyKey = cleanText(source.idempotency_key);
  const projectId = cleanText(input.project_id);
  let existingDocument: JsonObject | null = null;
  if (idempotencyKey) {
    const existing = (await listProjectDocuments(orgId, projectId)).find((item) => (
      cleanText(asObject(asObject(item.metadata).source).idempotency_key) === idempotencyKey
    ));
    if (existing && (["sent","viewed","signed","completed","void","declined","expired"].includes(cleanText(existing.status)) || cleanText(input.deliver || "none") === "none")) return { document: existing, missing_params: [], duplicate: true };
    existingDocument = existing || null;
  }
  const systemCtx = {
    orgId,
    branchId: "default",
    userId: "system_automation",
    identityId: "system_automation",
    permissions: {},
    role: "system"
  } as unknown as PlatformAuthContext;
  let documentTypeId = cleanText(input.document_type);
  if (!documentTypeId && cleanText(input.template_id)) {
    // The type comes from the template, which may not have been seeded yet:
    // this can be the organization's first document, or a scope's own template.
    await ensureDefaultDocumentAssets(orgId).catch(() => null);
    await ensureLibraryTemplate(orgId, cleanText(input.template_id)).catch(() => null);
    const template = await readDocumentTemplate(orgId, cleanText(input.template_id)).catch(() => null);
    documentTypeId = cleanText(asObject(template).document_type) || "generic";
  }
  const created = existingDocument ? { document: existingDocument } : await createDocumentInstance(orgId, projectId, {
    document_type: documentTypeId || "generic",
    template_id: cleanText(input.template_id) || undefined,
    ...(Object.prototype.hasOwnProperty.call(input, "workflow_id") ? { workflow_id: input.workflow_id } : {}),
    title: cleanText(input.title) || undefined,
    params: asObject(input.params),
    metadata: {
      source,
      ...(Object.keys(asObject(input.customer_presentation)).length ? { customer_presentation: asObject(input.customer_presentation) } : {}),
      ...(cleanText(input.assign_fill_to) ? { assign_fill_to: cleanText(input.assign_fill_to) } : {})
    }
  }, systemCtx);
  const issued = await issueDocument(orgId, cleanText(created.document.id), {}, systemCtx);
  if (issued.missing_params.length || cleanText(input.deliver || "none") === "none") {
    return { document: issued.document, missing_params: issued.missing_params };
  }
  // "portal" and "email" both create the public snapshot; email delivery is
  // the caller's concern (Postmark path) — the engine produces the artifact.
  const sent = await sendDocument(orgId, cleanText(created.document.id), {
    recipients: input.recipients,
    consent_contact: input.consent_contact,
    include_pdf: cleanText(input.deliver) === "email",
    include_portal: true
  }, systemCtx);
  return { document: sent.document, snapshot: sent.snapshot, missing_params: [] };
}

// ---------------------------------------------------------------------------
// Resolution — overrides → bindings → widget data → theme
// ---------------------------------------------------------------------------

/**
 * A document's theme: exactly the version it pins (style-pins.ts). One with no version (a preview of a document not
 * saved, such as the invoice draft) takes the theme's newest. A pinned version that is missing here would be lost
 * data; the newest is drawn rather than no theme at all.
 */
export async function resolveInstanceTheme(orgId: string, documentValue: JsonObject) {
  const typeDef = typeDefinitionFor(cleanText(documentValue.document_type));
  const themeRef = asObject(documentValue.theme_ref);
  const themeId = cleanText(themeRef.theme_id) || cleanText(typeDef.default_theme_id) || "thm_margin";
  const version = Number(themeRef.version || 0) || undefined;
  const themeVersion = await readDocumentThemeVersion(orgId, themeId, version).catch(() => null)
    ?? (version ? await readDocumentThemeVersion(orgId, themeId).catch(() => null) : null);
  const theme = asObject(asObject(themeVersion).definition);
  return {
    theme,
    theme_ref: { theme_id: themeId, version: Number(asObject(themeVersion).version || 0) || null }
  };
}

/** The pinned workflow definition for a document instance (null when none). */
async function workflowDefinitionForDocument(orgId: string, documentValue: JsonObject): Promise<JsonObject | null> {
  const ref = asObject(documentValue.workflow_ref);
  const workflowId = cleanText(ref.workflow_id);
  if (!workflowId) return null;
  // Drafts follow the workflow's CURRENT published version (same rule as
  // templates) so seeded workflow upgrades reach unsent documents; anything
  // sent/signed keeps its pinned version.
  const pinned = Number(ref.version || 0) || undefined;
  const isDraft = cleanText(documentValue.status) === "draft" || !cleanText(documentValue.status);
  const version = isDraft ? undefined : pinned;
  const workflowVersion = await readDocumentWorkflowVersion(orgId, workflowId, version).catch(() => null);
  const definition = asObject(asObject(workflowVersion).definition);
  return Object.keys(definition).length ? definition : null;
}

/**
 * Scope/line item lists arrive in proposal shape (unit_price in dollars, no
 * amounts). Repeater components and doc.computed totals bind against cents
 * fields, so resolution enriches each row with unit_price_cents/amount_cents
 * using the exact pricing math the doc.line_items widget uses
 * (proposals/scope.ts). Enrichment is resolution-time only — never persisted —
 * and additive, so the legacy widget resolver keeps working on the same rows.
 */
function enrichScopeRow(row: unknown): JsonObject | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const item = asObject(row);
  const price = scopeItemPriceResult(item);
  let amountCents = price.amount_cents;
  // Discount rows carry an explicit (often NEGATIVE) amount_cents that the
  // proposal pricing math ignores (it only honors positive dollar amounts).
  // When the standard math yields 0 and the row declares a nonzero explicit
  // amount, the explicit amount wins so negative line items survive.
  if (!amountCents && scopeItemSelected(item)) {
    const explicit = Number(item.amount_cents);
    if (Number.isFinite(explicit) && Math.round(explicit) !== 0) amountCents = Math.round(explicit);
  }
  return {
    ...item,
    selected: scopeItemSelected(item),
    unit_price_cents: moneyCents(item.unit_price ?? item.unitPrice ?? item.base_price ?? item.basePrice),
    amount_cents: amountCents
  };
}

// ---------------------------------------------------------------------------
// Conditional pricing (spec 10.4). Rows may carry, same framework as any
// other line item field:
//   condition   - expression string evaluated against the pricing scope
//                 (params/checkout/doc/now/org/project/customer/outputs);
//                 falsy -> the row is EXCLUDED (0 cents, dropped from the
//                 flat projection).
//   expires_at  - ISO timestamp; condition sugar for AND now < expires_at
//                 (unparseable values never expire).
//   pricing     - { formula } expression whose result is CENTS (rounded, may
//                 be negative); when present it overrides amount_cents.
//   badge       - short label carried through for rendering ("Expires 6/1").
//   discount    - true flags the row for distinct (negative) styling.
//
// Evaluation ORDER (two passes):
//   1. BASE pass - every non-conditional row (no condition/expires_at/
//      formula) prices normally; the top-level sum of those base amounts
//      becomes rows_subtotal_cents.
//   2. FORMULA pass - formula rows evaluate with the pricing scope extended
//      by rows_subtotal_cents (also aliased as computed.subtotal_cents), so
//      percent-style formulas ("round(rows_subtotal_cents * 3 / 100)")
//      always reference the base subtotal, never each other. Conditional
//      non-formula rows (fixed discounts) also resolve here, outside the
//      base sum.
// The EFFECTIVE amount is written onto each enriched tree row (0 when the
// condition fails) so the seeded computed expressions -
// sum(params.scope_items[].amount_cents) - stay correct without seed changes.
// ---------------------------------------------------------------------------

type PricedRowNode = {
  raw: JsonObject;
  item: JsonObject;
  condition: string;
  expires_at: string;
  formula: string;
  conditional: boolean;
  included: boolean;
  depth: number;
  /** Where the row lives in the params ("params.scope_items.0.children.2"), when known. */
  path: string;
  children: PricedRowNode[];
};

function rowExpired(expiresAt: string) {
  const cleaned = cleanText(expiresAt);
  if (!cleaned) return false;
  const at = Date.parse(cleaned);
  return Number.isFinite(at) ? Date.now() >= at : false;
}

function conditionTruthy(expr: string, scope: JsonObject) {
  const value = FMDocModel.evaluateSafe(expr, scope, false);
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

function buildPricedRows(rows: unknown[], scope: JsonObject, depth = 0, basePath = ""): PricedRowNode[] {
  const out: PricedRowNode[] = [];
  for (const [rowIndex, rowValue] of rows.entries()) {
    if (!rowValue || typeof rowValue !== "object" || Array.isArray(rowValue)) continue;
    const raw = rowValue as JsonObject;
    const item = enrichScopeRow(raw);
    if (!item) continue;
    const condition = cleanText(raw.condition);
    const expiresAt = cleanText(raw.expires_at);
    const formula = cleanText(asObject(raw.pricing).formula);
    const conditional = Boolean(condition || expiresAt || formula);
    let included = condition ? conditionTruthy(condition, scope) : true;
    if (included && rowExpired(expiresAt)) included = false;
    out.push({
      raw,
      item,
      condition,
      expires_at: expiresAt,
      formula,
      conditional,
      included,
      depth,
      path: basePath ? `${basePath}.${rowIndex}` : "",
      children: buildPricedRows(asArray(raw.children), scope, depth + 1, basePath ? `${basePath}.${rowIndex}.children` : "")
    });
  }
  return out;
}

/** Own (non-child) cents for a row, honoring explicit negative amounts. */
function pricedOwnCents(node: PricedRowNode): number {
  const price = scopeItemPriceResult(node.raw);
  let own = price.own_amount_cents;
  if (!own && !node.children.length && node.item.selected !== false) {
    const explicit = Number(node.raw.amount_cents);
    if (Number.isFinite(explicit) && Math.round(explicit) !== 0) own = Math.round(explicit);
  }
  return own;
}

/** Pass 1: rolled-up cents for a subtree, formula rows deferred as 0. */
function basePricedCents(node: PricedRowNode): number {
  if (!node.included || node.item.selected === false) return 0;
  if (node.formula) return 0;
  return pricedOwnCents(node) + node.children.reduce((sum, child) => sum + basePricedCents(child), 0);
}

/**
 * Pass 2: write the EFFECTIVE amount onto every enriched row. Formula rows
 * evaluate against the pricing scope + rows_subtotal_cents; excluded rows
 * become 0 so tree sums (computed subtotal/tax/total) stay correct.
 */
function finalizePricedCents(node: PricedRowNode, scope: JsonObject, rowsSubtotalCents: number): number {
  const childrenTotal = node.children.reduce((sum, child) => sum + finalizePricedCents(child, scope, rowsSubtotalCents), 0);
  let own = 0;
  if (node.formula) {
    const formulaScope: JsonObject = {
      ...scope,
      rows_subtotal_cents: rowsSubtotalCents,
      computed: { ...asObject(scope.computed), subtotal_cents: rowsSubtotalCents },
      row: node.item
    };
    own = Math.round(Number(FMDocModel.evaluateSafe(node.formula, formulaScope, 0)) || 0);
  } else {
    own = pricedOwnCents(node);
  }
  let total = own + childrenTotal;
  if (!node.included || node.item.selected === false) total = 0;
  node.item.amount_cents = total;
  if (node.conditional) node.item.condition_met = node.included;
  node.item.children = node.children.map((child) => child.item);
  return total;
}

function collectPricedProjection(nodes: PricedRowNode[]) {
  const flat: JsonObject[] = [];
  const conditional: JsonObject[] = [];
  // Conditional inventory covers EVERY condition-bearing row (even under an
  // excluded parent) so interactive surfaces can re-evaluate client-side with
  // the same expressions when checkout variables change (frozen but reactive).
  const inventory = (node: PricedRowNode) => {
    if (node.conditional) {
      const { children: _children, ...item } = node.item;
      conditional.push({ ...item, depth: node.depth, included: node.included });
    }
    node.children.forEach(inventory);
  };
  // Flat projection mirrors the legacy flattening: parents keep the rolled-up
  // amount, included children display "Included"; deselected AND
  // condition-excluded rows (plus their subtrees) are dropped.
  const project = (node: PricedRowNode) => {
    if (!node.included || node.item.selected === false) return;
    const includedChild = node.item.included === true && node.depth > 0;
    // A projection row has no children key at all (an undefined value is not JSON, and published actions refuse it).
    const { children: _children, ...item } = node.item;
    flat.push({
      ...item,
      // The row this projection line shows, so a value typed into the
      // rendered document is stored on the row (FMDocModel bindingTarget).
      ...(node.path ? { source_path: node.path } : {}),
      depth: node.depth,
      show_amount: !includedChild,
      // Line-item components pick a layout by row role: a parent heads its
      // group, children indent under it. indent_label remains for documents
      // pinned to template versions that still print it.
      variant: node.depth > 0 ? "child" : (node.children.length ? "group" : ""),
      indent_label: node.depth > 0 ? "    · " : ""
    });
    node.children.forEach(project);
  };
  nodes.forEach(inventory);
  nodes.forEach(project);
  return { flat, conditional };
}

/**
 * Full conditional-pricing enrichment for one scope/line item tree. Returns
 * the enriched tree (effective amounts written on), the flat projection, the
 * conditional-row inventory, and totals.
 *
 * options.formulaBaseCents overrides the rows_subtotal_cents the formula pass
 * sees — params.pricing_adjustments lists are ALL conditional (their own base
 * is 0), so their percent formulas evaluate against the scope/line item base
 * subtotal instead of themselves.
 */
function enrichConditionalRows(rows: unknown[], pricingScope: JsonObject, options: { formulaBaseCents?: number; sourcePath?: string } = {}) {
  const nodes = buildPricedRows(asArray(rows), pricingScope, 0, options.sourcePath || "");
  // rows_subtotal_cents = sum of top-level NON-conditional base amounts. All
  // condition-bearing rows sit outside this sum so formula rows never feed
  // each other and evaluation stays order-independent.
  const ownBaseCents = nodes.reduce((sum, node) => sum + (node.conditional ? 0 : basePricedCents(node)), 0);
  const baseSubtotalCents = Number.isFinite(Number(options.formulaBaseCents)) && options.formulaBaseCents !== undefined
    ? Math.round(Number(options.formulaBaseCents))
    : ownBaseCents;
  let totalCents = 0;
  for (const node of nodes) totalCents += finalizePricedCents(node, pricingScope, baseSubtotalCents);
  const { flat, conditional } = collectPricedProjection(nodes);
  return {
    tree: nodes.map((node) => node.item),
    rows: flat,
    conditional_rows: conditional,
    base_subtotal_cents: baseSubtotalCents,
    total_cents: totalCents
  };
}

/**
 * Option-slot normalization (spec 10.3, three-option workflows): the seeded
 * three-option workflow collects params.option_a_items/option_b_items/
 * option_c_items through three plain line_items_review steps (client kinds
 * cannot write into array indices). When params.proposal_options is absent,
 * resolution/solidify synthesize it from those slots so templates and
 * outputs.option_choice work off one canonical list. Explicit
 * proposal_options always wins; the synthesized list is resolution-time
 * derived data, never persisted back onto the instance params.
 */
const PROPOSAL_OPTION_SLOTS: Array<[slot: string, fallbackLabel: string]> = [
  ["option_a", "Good"],
  ["option_b", "Better"],
  ["option_c", "Best"]
];

/**
 * Apply customer selection-group picks to a scope-items tree. The value is the
 * doc.line_items / choice_group output shape: { selections: { <group_id>:
 * <item_id>, <item_id>: bool }, selected_ids: [...] } (bare maps accepted).
 * Only customer-selectable choice/optional rows are touched — fixed scope and
 * internal-only selections never move.
 */
export function applyScopeSelections(items: unknown[], rawValue: unknown): unknown[] {
  const value = asObject(rawValue);
  const map = asObject(value.selections && typeof value.selections === "object" ? value.selections : value);
  const selectedIds = asArray(value.selected_ids).map(cleanText).filter(Boolean);
  const hasIds = selectedIds.length > 0;
  const apply = (itemValue: unknown): unknown => {
    const item = asObject(itemValue);
    const selection = asObject(item.selection);
    const mode = cleanText(selection.mode);
    let next = item;
    // An alternative or an optional line on the document is the customer's to pick.
    if (mode === "choice" || mode === "optional") {
      const itemId = cleanText(item.id);
      const groupId = cleanText(selection.group_id);
      let selected: boolean | null = null;
      if (mode === "choice" && groupId && map[groupId] !== undefined) selected = cleanText(map[groupId]) === itemId;
      else if (mode === "optional" && typeof map[itemId] === "boolean") selected = map[itemId] === true;
      else if (hasIds) selected = selectedIds.includes(itemId);
      if (selected !== null) next = { ...item, selection: { ...selection, selected } };
    }
    if (Array.isArray(next.children) && next.children.length) {
      next = { ...next, children: next.children.map(apply) };
    }
    return next;
  };
  return items.map(apply);
}

/**
 * Whole-option alternatives in a scope: a choice whose options carry their
 * own lines (Good / Better / Best). Each row has the price the option would
 * have if chosen, so a page can compare all of them, not just the selected one.
 */
function scopePackageRows(items: unknown[]): JsonObject[] {
  const rows: JsonObject[] = [];
  const walk = (list: unknown[]) => {
    for (const value of list) {
      const item = asObject(value);
      const selection = asObject(item.selection);
      if (cleanText(selection.mode) !== "choice" || !asArray(item.children).length) { walk(asArray(item.children)); continue; }
      rows.push({
        id: cleanText(item.id),
        group_id: cleanText(selection.group_id),
        name: cleanText(item.display_name || item.name),
        description: cleanText(item.description),
        highlights: asArray(item.highlights).map(cleanText).filter(Boolean),
        selected: scopeItemSelected(item),
        price_cents: scopeItemPriceResult({ ...item, selection: { ...selection, selected: true } }).amount_cents
      });
    }
  };
  walk(items);
  return rows;
}

function normalizedProposalOptions(params: JsonObject): unknown[] {
  const explicit = asArray(params.proposal_options);
  if (explicit.length) return explicit;
  const synthesized: JsonObject[] = [];
  for (const [slot, fallbackLabel] of PROPOSAL_OPTION_SLOTS) {
    const items = asArray(params[`${slot}_items`]);
    if (!items.length) continue;
    synthesized.push(compactObject({
      id: slot,
      label: cleanText(params[`${slot}_label`]) || fallbackLabel,
      summary: cleanText(params[`${slot}_summary`]),
      items
    }));
  }
  return synthesized;
}

/**
 * Scope items are a TREE (an assembly like "Roof Replacement" with 30
 * children). Repeaters stamp one instance per ROW, so resolution also emits a
 * flat, depth-annotated projection under `scope_rows`/`line_rows` (parent
 * rows carry the rolled-up amount, included children display "Included",
 * show_amount=false) plus the `conditional_rows`/`line_conditional_rows`
 * inventory for client-side re-evaluation.
 */
function enrichLineItemParams(params: JsonObject, pricingScope: JsonObject): JsonObject {
  const next = { ...params };
  const scope: JsonObject = { ...pricingScope, params: next };
  let itemsBaseCents: number | null = null;
  for (const key of ["scope_items", "line_items"]) {
    const rows = next[key];
    if (!Array.isArray(rows) || !rows.length) continue;
    const priced = enrichConditionalRows(rows, scope, { sourcePath: `params.${key}` });
    if (itemsBaseCents === null) itemsBaseCents = priced.base_subtotal_cents;
    // Flat projection for repeaters (resolution-time only, never persisted).
    next[key] = priced.tree;
    next[key === "scope_items" ? "scope_rows" : "line_rows"] = priced.rows;
    next[key === "scope_items" ? "conditional_rows" : "line_conditional_rows"] = priced.conditional_rows;
    if (key === "scope_items") next.scope_packages = scopePackageRows(priced.tree);
  }
  // Pricing adjustments (spec 10.4 seeded examples): a dedicated list of
  // conditional rows (ACH discount / card fee / early-signing discount) that
  // never pollutes the scope editor. Formulas evaluate against the scope/line
  // item base subtotal; the projection lands under params.pricing_rows +
  // params.pricing_conditional_rows for the seeded adjustments repeater.
  const adjustments = next.pricing_adjustments;
  if (Array.isArray(adjustments) && adjustments.length) {
    const priced = enrichConditionalRows(adjustments, scope, { formulaBaseCents: itemsBaseCents ?? 0, sourcePath: "params.pricing_adjustments" });
    next.pricing_adjustments = priced.tree;
    next.pricing_rows = priced.rows;
    next.pricing_conditional_rows = priced.conditional_rows;
  }
  // Option groups (spec 10.3): each option's items enrich exactly like
  // scope_items, plus a per-option flat projection and total so templates can
  // bind {{params.proposal_options[0].total_cents | money}} or page-repeat
  // over params.proposal_options. Slot params (option_a_items...) synthesize
  // the list when it is absent (three-option workflow).
  const optionsValue = normalizedProposalOptions(next);
  if (Array.isArray(optionsValue) && optionsValue.length) {
    const explicitOptions = asArray(params.proposal_options).length > 0;
    next.proposal_options = optionsValue.map((value, optionIndex) => {
      const option = asObject(value);
      if (!Array.isArray(option.items) || !option.items.length) return option;
      const sourcePath = explicitOptions ? `params.proposal_options.${optionIndex}.items` : `params.${cleanText(option.id)}_items`;
      const priced = enrichConditionalRows(option.items, scope, { sourcePath });
      return {
        ...option,
        items: priced.tree,
        rows: priced.rows,
        conditional_rows: priced.conditional_rows,
        total_cents: priced.total_cents,
        // doc.choice_group option-shape aliases so summary pages can feed
        // "{{params.proposal_options}}" straight into the widget config.
        price_cents: priced.total_cents,
        description: cleanText(option.description) || cleanText(option.summary)
      };
    });
  }
  return next;
}

// ---------------------------------------------------------------------------
// Contract spec derivation (one-page legal agreement, spec §10.5). The legal
// template's specification checkboxes derive from the SELECTED scope rows
// (params.scope_rows — the flat projection, already filtered to selected /
// included rows) with robust name/ref matching, and the template binds each
// glyph as coalesce(params.spec.X, params.spec_derived.X) so explicit
// workflow overrides always win. Matching runs against a combined haystack of
// pricebook ref ids (underscores normalized to spaces), name, display name,
// description and selection group id — pricebook ids are stable where they
// exist, and the regexes cover org-renamed rows.
// ---------------------------------------------------------------------------

const CONTRACT_SPEC_MATCHERS: Array<[key: string, pattern: RegExp]> = [
  ["tear_off", /tear[\s_-]?off|remove existing roof/],
  ["haul_debris", /tear[\s_-]?off|haul|debris|disposal/],
  ["renail_deck", /re[\s_-]?nail/],
  ["replace_plywood", /plywood|decking|sheathing|\bosb\b/],
  ["ice_water_shield", /ice\s*&?\s*water|weather[\s_-]?watch|weather[\s_-]?lock/],
  ["ridge_vent", /ridge[\s_-]?vent/],
  ["box_vents", /box[\s_-]?vent/],
  ["intake_vents", /soffit|intake[\s_-]?vent/],
  ["flashing_valleys", /valley/],
  ["flashing_pipes", /pipe[\s_-]?(boot|flash)/],
  ["drip_edge", /drip[\s_-]?edge/],
  ["counter_flashing", /counter[\s_-]?flash|head[\s_-]?wall|side[\s_-]?wall/],
  ["furnace_flashing", /furnace/],
  ["gutters_5in", /gutter(?![\s_-]?(cover|guard|screen))|downspout/],
  ["gutter_covers", /gutter[\s_-]?(cover|guard|screen)/],
  ["install_shingle_system", /shingle|roof[\s_-]?replacement/]
];

/** Underlayment TYPE (the agreement's three-way select) — specific first. */
const CONTRACT_UNDERLAYMENT_MATCHERS: Array<[value: string, pattern: RegExp]> = [
  ["tiger_paw", /tiger[\s_-]?paw/],
  ["safeguard", /safe[\s_-]?guard/],
  ["synthetic", /synthetic|felt[\s_-]?buster|shingle[\s_-]?mate|underlayment/]
];

function contractSpecHaystack(rowValue: unknown) {
  const row = asObject(rowValue);
  const ref = asObject(row.pricebook_ref);
  return [
    cleanText(ref.item_id),
    cleanText(ref.catalog_item_id),
    cleanText(row.item_id),
    cleanText(row.name),
    cleanText(row.display_name),
    cleanText(row.description),
    cleanText(asObject(row.selection).group_id)
  ].filter(Boolean).join(" ").replace(/_/g, " ").toLowerCase();
}

/**
 * Derive the one-page agreement's spec booleans (+ underlayment type) from the
 * flat scope-row projection. Only TRUE keys are emitted — absent and false
 * behave identically under the template's coalesce override binding.
 */
export function deriveContractSpec(scopeRows: unknown[]): JsonObject {
  const haystacks = asArray(scopeRows).map(contractSpecHaystack).filter(Boolean);
  const derived: JsonObject = {};
  for (const [key, pattern] of CONTRACT_SPEC_MATCHERS) {
    if (haystacks.some((haystack) => pattern.test(haystack))) derived[key] = true;
  }
  for (const [value, pattern] of CONTRACT_UNDERLAYMENT_MATCHERS) {
    if (haystacks.some((haystack) => pattern.test(haystack))) {
      derived.underlayment = value;
      break;
    }
  }
  return derived;
}

/**
 * Resolve every "source:<id>" reference found across the given values.
 * Returns { "<id>": rows } — unknown/failing sources resolve to [].
 */
async function resolveSourcesFor(ctx: WidgetResolveContext, values: unknown[]): Promise<Record<string, unknown[]>> {
  const sources: Record<string, unknown[]> = {};
  for (const id of collectSourceIds(values)) {
    sources[id] = await resolveDocumentSource(id, ctx);
  }
  return sources;
}

/** Params whose value is exactly "source:<id>" get the resolved rows directly. */
function replaceSourceParamValues(params: JsonObject, sources: Record<string, unknown[]>): JsonObject {
  const next = { ...params };
  for (const [key, value] of Object.entries(next)) {
    if (key === DOCUMENT_SOURCES_PARAM_KEY) continue;
    const id = sourceIdFromString(value);
    if (id && sources[id] !== undefined) next[key] = sources[id];
  }
  return next;
}

export async function templateDefinitionFor(orgId: string, documentValue: JsonObject, atVersion?: number): Promise<JsonObject> {
  // Opt-in module materialization stores a validated render result. Reading,
  // signing and PDF generation never execute tenant code or refresh bindings.
  if (cleanText(asObject(documentValue.module_ref).execution_id) && Object.keys(asObject(documentValue.module_render)).length) {
    return cloneJson(asObject(documentValue.module_render));
  }
  const templateRef = asObject(documentValue.template_ref);
  const templateId = cleanText(templateRef.template_id);
  if (templateId) {
    // Drafts follow the template's CURRENT published version so preset
    // upgrades reach unsent documents; everything sent/signed keeps its pin
    // (snapshots freeze content anyway).
    const pinned = Number(templateRef.version || 0) || undefined;
    const isDraft = cleanText(documentValue.status) === "draft" || !cleanText(documentValue.status);
    const version = atVersion || (isDraft ? undefined : pinned);
    const templateVersion = await readDocumentTemplateVersion(orgId, templateId, version).catch(() => null);
    const definition = asObject(asObject(templateVersion).definition);
    if (Object.keys(definition).length) return definition;
  }
  // Template-free documents open as a ready-to-type Letter document with a
  // paginating body flow and editable header/footer regions.
  const fallback = (FMDocModel.createBlankDocument || FMDocModel.createDocument)({
    metadata: { document_type: cleanText(documentValue.document_type) }
  });
  return asObject(fallback);
}

/** The colors and fonts a marketing design is drawn in: a theme and the company's brand, and nothing else of the theme. */
/** Marketing has no theme to choose: every design is drawn with the type's fonts and the company's colors. Its looks are its own variants (marketing/declaration.ts). */
export async function marketingTheme(orgId: string, branding: JsonObject) {
  // FirstMate's own copy of the type's theme, whose colors come from the brand: an organization's edited copy of it
  // (its own colors, its theme list) is not marketing's.
  const themeId = cleanText(typeDefinitionFor("marketing").default_theme_id) || "thm_clean";
  const platform = asObject(asObject((await import("../config-library/library.js")).libraryData("document_theme", themeId)).definition);
  const themed = Object.keys(platform).length ? { theme: platform as JsonObject, theme_ref: { theme_id: themeId, version: null } } : await resolveInstanceTheme(orgId, { document_type: "marketing" });
  const theme_context = { branding, overrides: {} as JsonObject };
  return { ...themed, theme_vars: expandThemeFontVars(FMDocModel.resolveThemeTokens(themed.theme, theme_context)) as Record<string, string>, theme_context };
}

export async function resolveDocumentInstance(
  orgId: string,
  documentValue: JsonObject,
  options: {
    params?: JsonObject;
    overrides?: unknown[];
    themeRef?: JsonObject | null;
    themeOverrides?: JsonObject;
    snapshot?: JsonObject | null;
    target?: "static" | "interactive";
    /** Pricing scope checkout variables ({ payment_method, processing_fee_percent }). */
    checkout?: JsonObject;
    /** Render on this template version (an earlier version of the document, from its history). */
    templateVersion?: number;
    /** Keep where each bound value came from (editing as sent); renders the same. */
    trace?: boolean;
    /** Render this definition instead of the document's template (a template not saved yet: the document setup's previews). */
    definition?: JsonObject;
    /** Who is resolving it: a widget that reads published data reads it as them. */
    viewer?: PlatformAuthContext | null;
  } = {}
) {
  // A marketing design is public: it is filled in from its own small set of values (documents/marketing/resolve.ts).
  if (cleanText(documentValue.document_type) === "marketing") {
    return await (await import("./marketing/resolve.js")).resolveMarketing(orgId, options.definition || await templateDefinitionFor(orgId, documentValue, options.templateVersion), { target: options.target });
  }
  if (cleanText(asObject(documentValue.module_ref).execution_id) && Object.keys(asObject(documentValue.module_resolved)).length) {
    const captured = cloneJson(asObject(documentValue.module_resolved)) as {
      resolved_definition: JsonObject; widget_data: Record<string, unknown>; theme: JsonObject;
      theme_ref: JsonObject; theme_vars: Record<string, string>; theme_context: JsonObject;
      scope: JsonObject; sources: Record<string, unknown>; skipped_overrides: unknown[];
    };
    captured.resolved_definition = filterDocumentDefinitionByCapabilities(captured.resolved_definition, await documentCapabilityState(orgId));
    const refs = FMDocModel.widgetRefs(captured.resolved_definition);
    const allowedNodes = new Set(refs.map(ref => ref.node_id));
    captured.widget_data = Object.fromEntries(Object.entries(captured.widget_data).filter(([key]) => allowedNodes.has(key)));
    // Lifecycle overlays may change signature evidence, due-payment status and
    // this delivery's portal link. They must not reprice/refetch frozen inputs.
    const nodes = new Map<string, JsonObject>();
    const visit = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach(visit); return; }
      const node = asObject(value); if (cleanText(node.id)) nodes.set(cleanText(node.id), node);
      Object.values(node).forEach(visit);
    };
    visit(captured.resolved_definition);
    const ctx: WidgetResolveContext = { organizationId: orgId, document: documentValue,
      params: asObject(captured.scope.params), project: asObject(captured.scope.project),
      snapshot: options.snapshot || null, target: options.target || "interactive", services: widgetServices() };
    for (const ref of refs) {
      if (!["doc.signature", "doc.qr", "doc.pay_now"].includes(ref.id)) continue;
      const resolver = documentWidgetResolver(ref.id);
      if (resolver) captured.widget_data[ref.node_id] = await resolver(ctx, asObject(asObject(asObject(nodes.get(ref.node_id)).props).config));
    }
    return captured;
  }
  const capabilityState = await documentCapabilityState(orgId);
  const definition = filterDocumentDefinitionByCapabilities(options.definition ? cloneJson(options.definition) as JsonObject : await templateDefinitionFor(orgId, documentValue, options.templateVersion), capabilityState);
  const rawWorkflowDefinition = await workflowDefinitionForDocument(orgId, documentValue).catch(() => null);
  const workflowDefinition = rawWorkflowDefinition ? filterWorkflowByCapabilities(rawWorkflowDefinition, capabilityState) : null;
  const overrides = options.overrides !== undefined ? asArray(options.overrides) : asArray(documentValue.overrides);
  const applied = FMDocModel.applyOverrides(definition, overrides);
  let params: JsonObject = await deriveAccountParams(orgId, documentValue, { ...asObject(documentValue.params), ...asObject(options.params) });
  const outputs = asObject(documentValue.outputs);
  const entities = await documentScopeEntities(orgId, documentValue, params);
  // Cents enrichment for scope/line item lists (repeater + computed bindings),
  // evaluated against the full pricing scope so conditional rows (spec 10.4)
  // see checkout/doc/now alongside params and entities.
  const checkout = normalizedCheckout(options.checkout);
  const docScope = documentDocScope(documentValue);
  const pricingScope: JsonObject = {
    outputs,
    checkout,
    doc: docScope,
    org: entities.org,
    project: entities.project,
    customer: entities.customer,
    now: nowIso(),
    computed: {}
  };
  params = enrichLineItemParams(params, pricingScope);
  // One-page legal agreements (document_type contract): derive the spec
  // checkboxes from the enriched flat scope rows. Resolution-time only —
  // never persisted; explicit params.spec.* overrides win in the template's
  // coalesce bindings.
  if (cleanText(documentValue.document_type) === "contract") {
    params = { ...params, spec_derived: deriveContractSpec(asArray(params.scope_rows)) };
  }
  // What only some templates read is loaded for those (documents/variables): the project's other documents, and the
  // company's own custom fields.
  const definitionText = JSON.stringify([applied.document, asObject(definition.components)]);
  const others = await jobDocuments(orgId, documentValue, definitionText);
  if (others) entities.project = { ...entities.project, job_documents: others };
  if (definitionText.includes("org.custom_field_values")) (entities.org as JsonObject).custom_field_values = valuesOf(asObject(asObject(await readDocument(orgId, "organization_custom_fields", "values").catch(() => null)).data), "organization");
  // Branding is the version the document pins (style-pins.ts), logo included; a document without one (a preview
  // of one not saved) reads the organization's branding as it is now.
  const pinnedBranding = await readBrandingVersion(orgId, documentValue.branding_ref);
  const branding = pinnedBranding ? pinnedBranding.branding : await organizationBranding(orgId, cleanText(documentValue.branch_id || "default"));
  const staticTarget = options.target === "static";
  const logoUrl = pinnedBranding ? pinnedBranding.logo_url : await organizationLogoUrl(orgId, branding, asObject(entities.org), staticTarget);
  // Named data sources: pre-scan the working definition + workflow + params
  // for "source:<id>" strings, resolve each unique source server-side, inject
  // the rows under params.__sources and rewrite the sugar strings to
  // "{{params.__sources['<id>']}}" expressions (see sources/registry.ts).
  let workingDefinition = applied.document;
  const sourceCtx: WidgetResolveContext = {
    organizationId: orgId,
    document: documentValue,
    params,
    project: entities.project,
    snapshot: options.snapshot || null,
    target: options.target || "interactive",
    services: widgetServices()
  };
  const sources = await resolveSourcesFor(sourceCtx, [workingDefinition, workflowDefinition, params]);
  if (Object.keys(sources).length) {
    workingDefinition = rewriteSourceStrings(workingDefinition);
    params = replaceSourceParamValues(params, sources);
    params = { ...params, [DOCUMENT_SOURCES_PARAM_KEY]: sources };
  }
  const scopeData: JsonObject = {
    params,
    outputs,
    org: { ...entities.org, branding, logo_url: logoUrl },
    project: entities.project,
    customer: entities.customer,
    // Extended doc entity (sent_at/first_viewed_at/expiry hints) flows into
    // FMDocModel.resolveBindings via buildScope's doc passthrough so template
    // expressions like days_since(doc.sent_at) evaluate server-side too.
    doc: docScope,
    // checkout rides on the returned scope for client-side re-evaluation of
    // conditional rows (portal pay flow); server-side row evaluation already
    // happened in enrichLineItemParams with this same object.
    checkout,
    // Component defs visible during resolution: template defs merged under the
    // working (override-applied) document's own defs. An org component library
    // collection can layer in here later without changing the call shape.
    components: FMDocModel.mergedComponents(workingDefinition, asObject(definition.components))
  };
  const resolvedDefinition = FMDocModel.resolveBindings(workingDefinition, scopeData, options.trace ? { trace: true } : undefined);
  if (options.trace) {
    classifyTracedBindings(resolvedDefinition, documentValue);
    annotateAsSentNodes(resolvedDefinition, definition, overrides);
  }
  // Media picker refs ({media_id, variant}) become loadable URLs; static/PDF
  // resolution inlines them as data URIs like widget static renders do.
  await attachImageMediaUrls(orgId, resolvedDefinition, staticTarget);
  const widgetProblems: JsonObject = {};
  const widgetCtx: WidgetResolveContext = {
    organizationId: orgId,
    document: documentValue,
    params,
    project: entities.project,
    snapshot: options.snapshot || null,
    target: options.target || "interactive",
    services: widgetServices(),
    scope: { ...scopeData, computed: asObject(resolvedDefinition.computed_values) },
    viewer: options.viewer || null,
    trace: options.trace === true,
    problems: widgetProblems
  };
  const widgetData = await resolveDocumentWidgetData(resolvedDefinition, widgetCtx);
  for (const value of Object.values(widgetData)) {
    const view = asObject(asObject(value).view);
    if (Object.keys(view).length) {
      const drawn = { kind: "view", root: view };
      await attachImageMediaUrls(orgId, drawn, staticTarget);
      (value as JsonObject).view = drawn.root;
      if (options.trace) classifyTracedBindings(drawn, documentValue);
    }
  }
  const themed = options.themeRef !== undefined
    ? { theme: asObject(asObject(await readDocumentThemeVersion(orgId, cleanText(asObject(options.themeRef).theme_id), Number(asObject(options.themeRef).version || 0) || undefined).catch(() => null)).definition), theme_ref: asObject(options.themeRef) }
    : await resolveInstanceTheme(orgId, documentValue);
  const themeContext = {
    branding,
    overrides: { ...asObject(documentValue.theme_overrides), ...asObject(options.themeOverrides) }
  };
  // Bare font family names in theme tokens expand to the renderer's exact
  // fallback stacks so fonts stay consistent across every page and surface.
  const themeVars = expandThemeFontVars(FMDocModel.resolveThemeTokens(themed.theme, themeContext));
  return {
    resolved_definition: resolvedDefinition,
    widget_data: widgetData,
    widget_problems: widgetProblems,
    theme: themed.theme,
    theme_ref: themed.theme_ref,
    theme_vars: themeVars,
    theme_context: themeContext,
    scope: scopeData,
    sources,
    skipped_overrides: applied.skipped
  };
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export async function createSnapshot(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext | null) {
  // Resolving inlines images from object storage and may render a PDF: the document is held by a lease, and only
  // the writes below run in a transaction (documents/signing/store.ts).
  return withDocumentChange({ cut: "snapshot", documentId, userId: ctx?.userId, label: cleanText(input.reason) }, () => withDocumentWorkLock(orgId, documentId, () => createSnapshotLocked(orgId, documentId, input, ctx)));
}
async function createSnapshotLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext | null) {
  await assertSigningEditable(orgId, documentId);
  let document = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, document);
  const capabilityState = await documentCapabilityState(orgId);
  const expectedRevision = Number(input.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(document.revision || 0)) {
    throw conflict("document_revision_conflict", "Document revision does not match.");
  }
  document = await persistAccountParams(orgId, document);
  const reason = cleanText(input.reason || "manual") || "manual";
  // The public token is minted BEFORE widget resolution so doc.qr/doc.pay_now
  // can compute the portal URL that gets frozen into the snapshot.
  const publicToken = randomUUID();
  // Snapshots freeze data for BOTH print and portal, so widgets resolve in
  // static mode (small images inline as data URIs the PDF harness can load).
  const resolved = await resolveDocumentInstance(orgId, document, {
    target: "static",
    viewer: ctx,
    snapshot: { public_token: publicToken }
  });
  const snapshots = await listDocumentSnapshots(orgId, documentId);
  const snapshotNumber = snapshots.length + 1;
  const id = `document_snapshot_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const now = nowIso();
  const data: JsonObject = {
    schema_version: DOCUMENT_SNAPSHOT_SCHEMA_VERSION,
    language_snapshot: await companyDocumentLanguage(orgId, cleanText(document.branch_id || "default")),
    id,
    organization_id: orgId,
    branch_id: cleanText(document.branch_id || "default") || "default",
    project_id: cleanText(document.project_id),
    document_id: documentId,
    document_type: cleanText(document.document_type),
    title: cleanText(document.title),
    status: cleanText(document.status),
    snapshot_number: snapshotNumber,
    reason,
    materials_deliverables: (await import("../materials/calculus.js")).validateDeliverables(document.materials_deliverables || asObject((await templateDefinitionFor(orgId, document)).program).deliverables),
    resolved_definition: cloneJson(resolved.resolved_definition),
    widget_data: cloneJson(resolved.widget_data),
    sources: cloneJson(resolved.sources || {}),
    theme: cloneJson(resolved.theme),
    theme_vars: cloneJson(resolved.theme_vars),
    params: cloneJson(asObject(document.params)),
    output_defs: cloneJson(filterOutputDefinitionsByCapabilities(asObject(document.output_defs), capabilityState)),
    outputs: cloneJson(asObject(document.outputs)),
    evidence: {},
    public_token: publicToken,
    pdf: {},
    customer_completion_message: (await readDocumentDeliveryDefaults(orgId, cleanText(document.branch_id) || "default")).completion_message,
    locked: true,
    locked_at: now,
    created_by_user_id: ctx?.userId || "",
    created_at: now,
    updated_at: now,
    metadata: asObject(input.metadata)
  };
  // The snapshot, the document's pointer to it and the event land together or not at all.
  const snapshot = await withSigningLock(orgId, documentId, async () => {
    const pointed = await saveDocumentInstance(orgId, documentId, {
      ...document,
      delivery: {
        ...deliveryState(document.delivery),
        current_snapshot_id: id,
        public_token: publicToken
      },
      updated_at: now
    });
    // The document's revision with this snapshot as its current one: a later revision is an edit the snapshot
    // does not show (generateDocumentPdf makes a new one for a document not sent yet).
    const saved = await saveDocumentSnapshot(orgId, id, { ...data, document_revision: Number(pointed.revision || 0) });
    await recordDocumentEvent(orgId, document, "document.snapshot_created", { snapshot_id: id, reason }, ctx, { emit: false });
    return saved;
  });
  if (input.generate_pdf === true) {
    await generateDocumentPdf(orgId, documentId, { snapshot_id: id, store: true }, ctx).catch(() => null);
  }
  return snapshot;
}

type ServerLanguage = Awaited<ReturnType<typeof serverLanguage>>;

/**
 * GP-27: what a sent document's email says, the one text the send writes and its dialog previews: the subject, and
 * the body for a recipient (greeting, the sender's note or the default line, and their link).
 */
function documentEmailCopy(language: ServerLanguage, typeDef: DocumentTypeDefinition, document: JsonObject) {
  const type = typeDef.label;
  return {
    subject: `${type}: ${cleanText(document.title) || type}`,
    greeting: (name: string) => language.text("notifications", "document_greeting", `Hi ${name || "there"},`, { name: name || "there" }),
    ready: language.text("notifications", "document_ready", `Your ${type.toLowerCase()} is ready to review.`, { type: type.toLowerCase() }),
    link: (url: string) => language.text("notifications", "document_link", `Review and respond here: ${url}`, { url }),
    /** Without a link (the send's include_portal off) there is no link line. */
    text(name: string, message: string, url: string) { return [this.greeting(name), "", message || this.ready, ...(url ? ["", this.link(url)] : [])].join("\n"); }
  };
}

/**
 * GP-27: a document's email goes out from the company's address (its domain once that sends, else its FirstMate Mail
 * inbox) and, for a project's document, onto the project's Communications email, a thread per recipient, where their
 * reply lands too. A document with no project is sent as the company's transactional mail.
 */
async function sendDocumentEmail(orgId: string, document: JsonObject, mail: { to: string; subject: string; text: string; userId: string; metadata: JsonObject; idempotencyKey: string; attachments?: Array<{ name: string; contentType: string; content: Uint8Array | string }> }) {
  const branchId = cleanText(document.branch_id || "default") || "default";
  const projectId = cleanText(document.project_id);
  const source = { type: "user", id: "document_delivery", user_id: mail.userId };
  if (projectId) {
    const { sendProjectEmail } = await import("../comms/service.js");
    const sent = await sendProjectEmail(orgId, branchId, projectId, {
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      purpose: "transactional",
      tags: ["document-send"],
      source,
      metadata: mail.metadata,
      idempotency_key: mail.idempotencyKey,
      ...(mail.attachments?.length ? { attachments: mail.attachments.map((file) => ({ name: file.name, content_type: file.contentType, content: file.content })) } : {})
    }).then((result) => asObject(result)).catch(() => null);
    // A project the communications store cannot thread (one with no record there) still gets its email, once: the
    // idempotency key is the same, so a message the thread already recorded is not sent twice.
    if (sent) {
      const message = asObject(sent.message);
      const ok = cleanText(message.status) !== "failed";
      return { ok, success: ok, message, result: sent };
    }
  }
  return sendOrganizationTransactionalEmail({
    organizationId: orgId,
    branchId,
    to: mail.to,
    subject: mail.subject,
    textBody: mail.text,
    purpose: "transactional",
    projectId,
    tags: ["document-send"],
    source,
    metadata: mail.metadata,
    idempotencyKey: mail.idempotencyKey,
    attachments: mail.attachments
  });
}

/**
 * Customer financing (docs/architecture/financing.md): the lines a document's email ends with while the organization has
 * Financing in Document Emails on, "" otherwise. Never on a private document (a purchase order).
 */
async function documentEmailFinancing(orgId: string, document: JsonObject) {
  if (documentTypeIsPrivate(document.document_type)) return "";
  try {
    const { financingPlacement, financingEmailText } = await import("../financing/service.js");
    const company = cleanText(asObject(await readOrganization(orgId).catch(() => ({}))).name);
    const view = await financingPlacement(orgId, "email", { projectId: cleanText(document.project_id), company });
    return view ? financingEmailText(view) : "";
  } catch { return ""; }
}

/**
 * GP-27: what the send dialog shows before anything is sent: who the email comes from, its subject and its text with
 * `{name}`, `{message}` and `{link}` left for the dialog to fill as the person types, and whether the company's email is
 * set up. Reads only: the FirstMate Mail inbox a first send creates is not created here.
 */
export async function documentSendPreview(orgId: string, documentId: string, ctx: PlatformAuthContext) {
  const document = await readDocumentInstance(orgId, documentId);
  requireDocumentDepartmentAccess(ctx, document);
  const branchId = cleanText(document.branch_id || "default") || "default";
  const typeDef = typeDefinitionFor(cleanText(document.document_type));
  const language = await serverLanguage(resolveContext(), ["notifications"]);
  const copy = documentEmailCopy(language, typeDef, document);
  const [{ listSenderIdentities }, engine, capabilities, organization, defaults] = await Promise.all([
    import("../messaging/communications_storage.js"),
    import("../email/engine.js"),
    import("../platform/capabilities.js"),
    readOrganization(orgId).then(asObject).catch(() => ({} as JsonObject)),
    readDocumentDeliveryDefaults(orgId, branchId)
  ]);
  const identities = (await listSenderIdentities(orgId, branchId, "email").catch(() => [] as JsonObject[])).map(asObject)
    .filter((identity) => cleanText(identity.status) !== "disabled" && cleanText(identity.address));
  const sends = (identity: JsonObject) => engine.domainIdentitySends(identity as never);
  const sender = identities.find((identity) => sends(identity) && identity.is_default === true) || identities.find(sends)
    || identities.find((identity) => cleanText(identity.id) === engine.FIRSTMATE_MAIL_IDENTITY_ID) || null;
  const emailOn = await capabilities.isCapabilityEnabled(orgId, "comms.email").catch(() => false);
  return {
    from: {
      name: cleanText(sender?.display_name) || cleanText(organization.name || organization.display_name),
      address: cleanText(sender?.address),
      kind: !sender ? "" : sends(sender) ? "domain" : "firstmate_mail"
    },
    subject: copy.subject,
    text: copy.text("{name}", "{message}", "{link}"),
    default_message: copy.ready,
    attachment: `${cleanText(document.title) || typeDef.label}.pdf`,
    include_pdf: defaults.send_include_pdf !== false,
    include_portal: defaults.send_include_portal !== false,
    financing: await documentEmailFinancing(orgId, document),
    email: { on: emailOn === true, can_set_up: hasPermission(ctx, "manage_company_settings") }
  };
}

/** How a caller that is not an issuer was let send this one document. `field_assignment`: a field route already checked
 *  that the person may present documents (crew.signatures.present) and that this document is on a project they are
 *  assigned to (workforce/crew_api.ts). Set only by server code, never read from a request. */
export type DocumentSendAuthority = { field_assignment?: true };
/**
 * Where a recipient reads, signs and pays: the project's customer portal, opened on the document. A signer's link carries
 * their own signing credential in its fragment, which browsers never send to a server. A document with no project has no
 * portal and keeps the direct link.
 */
async function customerPortalOf(orgId: string, document: JsonObject): Promise<JsonObject> {
  if (!cleanText(document.project_id)) return {};
  return (await import("../platform/api.js")).ensureCustomerPortalRecord(orgId, cleanText(document.project_id), {}, cleanText((await import("../src/config/env.js")).env.publicBaseUrl))
    .then(result => asObject(result.portal)).catch(() => ({} as JsonObject));
}
function customerDocumentUrl(portal: JsonObject, documentId: string, invitationToken: string, documentToken = "") {
  const home = cleanText(portal.live_url);
  return home ? `${home}${home.includes("?") ? "&" : "?"}document=${encodeURIComponent(documentId)}${invitationToken ? `#sign=${encodeURIComponent(invitationToken)}` : ""}` : publicDocumentPortalUrl(invitationToken || documentToken);
}
/** Where somebody goes on signing with this credential. */
export async function customerSigningUrl(orgId: string, documentId: string, invitationToken: string) {
  return customerDocumentUrl(await customerPortalOf(orgId, await readDocumentInstance(orgId, documentId)), documentId, invitationToken);
}

export async function sendDocument(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext, authority: DocumentSendAuthority = {}) {
  // A send resolves, renders, stores and emails. It holds the document by a lease (documents/signing/store.ts);
  // what makes the document sent (the signing package, the sent status, the invoice's receivable and the sent event)
  // is one short transaction, and email and text go out only after it has committed.
  return withDocumentChange({ cut: "send", documentId, userId: ctx.userId }, () => withDocumentWorkLock(orgId, documentId, () => sendDocumentLocked(orgId, documentId, input, ctx, authority)));
}
async function sendDocumentLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext, authority: DocumentSendAuthority = {}) {
  if (ctx.userId !== "system_automation" && authority.field_assignment !== true && !hasPermission(ctx, "issue_documents")) throw forbidden("signature_issue_permission", "Document issuing permission is required to assign signers and send contracts.");
  let before = await readDocumentInstance(orgId, documentId);
  const defaults = await readDocumentDeliveryDefaults(orgId, cleanText(before.branch_id) || "default");
  // A company with no contact on file still has the person sending: they are
  // who a signer reaches for a paper copy until the company sets its own.
  const senderContact = cleanText(asObject(ctx.identity).email) || cleanText(asObject(ctx.user).email) || cleanText(asObject(asObject(ctx.userDocument).data).email);
  // A private document (a purchase order, GP-231) goes only as a PDF: no portal link, which is the customer's.
  const privateType = documentTypeIsPrivate(before.document_type);
  input = {
    ...input,
    ...(cleanText(input.consent_contact) || cleanText(asObject(before.metadata).consent_contact) || !senderContact || ctx.userId === "system_automation" ? {} : { consent_contact_fallback: senderContact }),
    include_pdf: privateType ? true : input.include_pdf ?? defaults.send_include_pdf,
    include_portal: privateType ? false : input.include_portal ?? defaults.send_include_portal
  };
  if (privateType && !asArray(input.recipients).some((recipient) => cleanText(asObject(recipient).email))) {
    throw badRequest("document_recipient_required", "Name who gets this document: it is never sent to the customer's portal.");
  }
  const applied = FMDocModel.applyOverrides(await templateDefinitionFor(orgId, before), asArray(before.overrides));
  const inferred = inferSignatureDefinitions(asObject(applied.document), asObject(before.output_defs));
  if (JSON.stringify(inferred) !== JSON.stringify(before.output_defs)) before = await saveDocumentInstance(orgId, documentId, { ...before, output_defs: inferred });
  let recipients = asArray(input.recipients).map(asObject);
  if (!recipients.length && Object.keys(signatureDefinitions(before.output_defs)).length) {
    const project = asObject(asObject(await readDocument(orgId, "projects", cleanText(before.project_id)).catch(() => null)).data);
    const contacts = asArray(project.contacts).map(asObject).filter(c => cleanText(c.email));
    if (contacts.length === 1) recipients = [{ ...contacts[0], role: "customer" }];
  }
  await validateSigningIssue(orgId, before, recipients, input);
  const snapshot = await createSnapshot(orgId, documentId, {
    ...input,
    reason: "send",
    generate_pdf: input.include_pdf === true || input.prepare_pdf === true
  }, ctx);
  const document = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, document);
  const now = nowIso();
  const delivery = deliveryState(document.delivery);
  // Where a recipient reads, signs and pays (customerPortalOf).
  const portalRecord = await customerPortalOf(orgId, document);
  // What staff open to see the customer's view: the portal's preview, which
  // signs, accepts and pays nothing (enforced on the server).
  const previewHome = cleanText(portalRecord.preview_url);
  const previewUrl = previewHome ? `${previewHome}${previewHome.includes("?") ? "&" : "?"}document=${encodeURIComponent(documentId)}` : "";
  const customerLink = (invitationToken = "") => customerDocumentUrl(portalRecord, documentId, invitationToken, cleanText(snapshot.public_token));
  const { signing, updated } = await withSigningLock(orgId, documentId, async () => {
  const signing = await issueSigningPackage(orgId, document, snapshot, recipients, input);
  const updated = await saveDocumentInstance(orgId, documentId, {
    ...document,
    status: advanceStatus(document.status, "sent"),
    delivery: {
      ...delivery,
      sent_at: now,
      send_count: delivery.send_count + 1,
      current_snapshot_id: cleanText(snapshot.id),
      public_token: cleanText(snapshot.public_token),
      recipients: recipients.length ? recipients : delivery.recipients,
      include_pdf: input.include_pdf === true,
      include_portal: input.include_portal !== false
    },
    metadata: { ...asObject(document.metadata), ...(cleanText(input.consent_contact) ? { consent_contact: cleanText(input.consent_contact) } : {}) },
    updated_by_user_id: ctx.userId,
    updated_at: now
  });
  await applyInvoiceOnSend(orgId, updated, ctx);
  await recordDocumentEvent(orgId, updated, "document.sent", {
    snapshot_id: cleanText(snapshot.id),
    recipients: recipients.map((recipient) => compactObject({
      name: cleanText(recipient.name),
      email: cleanText(recipient.email),
      phone: cleanText(recipient.phone)
    }))
  }, ctx);
  return { signing, updated };
  });
  const recipientUrl = (recipient: JsonObject) => {
    const invitation = signing.invitations.find(i => i.signer_id === (recipient.signer_id || recipient.role || "customer") && (!i.email || i.email === cleanText(recipient.email).toLowerCase()));
    return customerLink(cleanText(invitation?.token));
  };
  const portalUrl = customerLink();
  const emailed: JsonObject[] = [];
  const attachment = input.include_pdf === true
    ? await readDocumentPdfFile(orgId, documentId, "", cleanText(snapshot.id)).catch(() => null)
    : null;
  if ((input.include_portal !== false && portalUrl) || attachment) {
    const typeDef = typeDefinitionFor(cleanText(updated.document_type));
    const language = await serverLanguage(resolveContext(), ["notifications"], snapshot.language_snapshot as LanguageSnapshot | undefined);
    const copy = documentEmailCopy(language, typeDef, updated);
    const financing = input.include_financing === false ? "" : await documentEmailFinancing(orgId, updated);
    for (const recipient of recipients) {
      const email = cleanText(recipient.email);
      if (!email) continue;
      noteExternalWork("document_email");
      const result = await sendDocumentEmail(orgId, updated, {
        to: email,
        subject: copy.subject,
        text: [copy.text(cleanText(recipient.name), cleanText(input.message), input.include_portal !== false ? recipientUrl(recipient) : ""), ...(financing ? ["", financing] : [])].join("\n"),
        userId: ctx.userId,
        metadata: { document_id: cleanText(updated.id), snapshot_id: cleanText(snapshot.id) },
        idempotencyKey: `document_email:${cleanText(snapshot.id)}:${email}:${cleanText(recipient.signer_id || recipient.role || "copy")}`,
        attachments: attachment ? [{ name: attachment.fileName, contentType: attachment.contentType, content: attachment.bytes }] : undefined
      }).catch((error) => ({ ok: false, success: false, error: error instanceof Error ? error.message : "email_failed" }));
      emailed.push(compactObject({ email, ...asObject(result) }));
    }
  }
  // SMS delivery rides the consolidated comms engine. When the SMS transport
  // (Telnyx) is not yet provisioned the message is still recorded on the
  // project conversation and the send is a graceful no-op — flipping the
  // transport on later makes this path live without further changes here.
  const texted: JsonObject[] = [];
  if (input.include_portal !== false && portalUrl && cleanText(updated.project_id)) {
    const typeDef = typeDefinitionFor(cleanText(updated.document_type));
    for (const recipient of recipients) {
      const phone = cleanText(recipient.phone);
      if (!phone) continue;
      // The person's own message, or nothing: FirstMate writes no text for a business (messaging/own_words.ts). The email
      // still goes. A business already texting the earlier words keeps them.
      const words = cleanText(input.message) || (await hasTextedBefore(orgId, "document") ? `Your ${typeDef.label.toLowerCase()} "${cleanText(updated.title) || typeDef.label}" is ready to review.` : "");
      if (!words) { texted.push({ phone, ok: false, error: "no_message" }); continue; }
      noteExternalWork("document_sms");
      const result = await sendProjectSms(
        orgId,
        cleanText(updated.branch_id || "default") || "default",
        cleanText(updated.project_id),
        {
          to: phone,
          text: `${words} ${recipientUrl(recipient)}`,
          source: { type: "user", id: "document_delivery", user_id: ctx.userId },
          idempotency_key: `document_sms:${cleanText(snapshot.id)}:${phone}`
        },
        ctx
      ).catch((error) => ({ ok: false, success: false, error: error instanceof Error ? error.message : "sms_failed" }));
      texted.push(compactObject({ phone, ...(asObject(result).ok !== undefined || asObject(result).error ? asObject(result) : { queued: true }) }));
    }
  }
  await syncProjectSignatureRequirements(orgId, cleanText(updated.project_id)).catch(() => null);
  return { document: updated, snapshot, portal_url: portalUrl, preview_url: previewUrl, emailed, texted, signing: signing.pkg ? { package_id: signing.pkg.id, invitations: signing.invitations.map(i => ({ ...i, portal_url: customerLink(cleanText(i.token)) })) } : null };
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export function fallbackPagesFromDefinition(definition: JsonObject) {
  const pages: Array<{ title?: string; body?: string }> = [];
  for (const pageValue of asArray(definition.pages)) {
    const page = asObject(pageValue);
    const lines: string[] = [];
    const visit = (nodeValue: unknown) => {
      const node = asObject(nodeValue);
      if (node.type === "text") {
        for (const block of asArray(asObject(node.props).blocks)) {
          const text = asArray(asObject(block).runs).map((run) => cleanText(asObject(run).text)).join("");
          if (cleanText(text)) lines.push(text);
        }
      }
      asArray(node.children).forEach(visit);
    };
    asArray(page.children).forEach(visit);
    pages.push({ title: cleanText(page.name || page.role) || undefined, body: lines.join("\n") });
  }
  return pages;
}

/** Whether someone outside has this snapshot as their copy: sent, signed, or shared in the customer portal unsent. */
function snapshotDelivered(document: JsonObject, snapshot: JsonObject) {
  return Boolean(cleanText(deliveryState(document.delivery).sent_at)) || isLockedSigned(document) || cleanText(snapshot.reason) === "portal_share";
}

/** Whether a document not delivered yet has changed since its snapshot was made (by revision). */
export function snapshotOutdated(document: JsonObject, snapshot: JsonObject) {
  if (snapshotDelivered(document, snapshot)) return false;
  return Number(snapshot.document_revision || 0) !== Number(document.revision || 0);
}

export async function generateDocumentPdf(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext | null) {
  // The render and the stored file happen under a lease; only recording the file on the snapshot and the document
  // is a transaction (documents/signing/store.ts).
  return withDocumentChange({ cut: "pdf", documentId, userId: ctx?.userId }, () => withDocumentWorkLock(orgId, documentId, () => generateDocumentPdfLocked(orgId, documentId, input, ctx)));
}
async function generateDocumentPdfLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext | null) {
  const document = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, document);
  const retainedPackage = await packageForSnapshot(orgId, cleanText(input.snapshot_id || deliveryState(document.delivery).current_snapshot_id));
  if (retainedPackage?.content_hash) {
    const retained = (await signingPdf(orgId, retainedPackage.snapshot_id))!;
    const pdf = await (await import("pdf-lib")).PDFDocument.load(retained.bytes);
    return { ...retained, snapshot: await readDocumentSnapshot(orgId, retainedPackage.snapshot_id), pageCount: pdf.getPageCount(), media: null, media_ref: null };
  }
  let snapshotId = cleanText(input.snapshot_id || deliveryState(document.delivery).current_snapshot_id);
  let snapshot = snapshotId ? await readDocumentSnapshot(orgId, snapshotId).catch(() => null) : null;
  // A document not sent yet shows its edits: its current snapshot is used only while the document is at the
  // revision the snapshot was made from. A document sent, or shared in the portal, keeps the snapshot its recipients have
  // until it is sent again; a signed one never reaches here (its sealed package, above).
  if (snapshot && !cleanText(input.snapshot_id) && snapshotOutdated(document, snapshot)) snapshot = null;
  if (!snapshot) {
    snapshot = await createSnapshot(orgId, documentId, { reason: "pdf" }, ctx);
    snapshotId = cleanText(snapshot.id);
  }
  const resolvedDefinition = asObject(snapshot.resolved_definition);
  const paper = FMDocModel.documentPaper(resolvedDefinition, asObject(snapshot.theme));
  const title = cleanText(input.title || snapshot.title || document.title || "Document") || "Document";
  let rendered: { bytes: Buffer; fileName: string; pageCount: number };
  try {
    const html = await buildRenderHarnessHtml({
      organization_id: orgId,
      resolved_definition: resolvedDefinition,
      language_snapshot: snapshot.language_snapshot as LanguageSnapshot | undefined,
      theme: asObject(snapshot.theme),
      // The snapshot's theme_vars are resolved (branding and overrides) when it
      // is made; the portal and the internal locked view render from them too.
      themeContext: Object.keys(asObject(snapshot.theme_vars)).length
        ? { overrides: asObject(snapshot.theme_vars) }
        : { branding: asObject(await readBrandingVersion(orgId, document.branding_ref).catch(() => null))?.branding as JsonObject || await organizationBranding(orgId, cleanText(document.branch_id || "default")), overrides: asObject(document.theme_overrides) },
      widgetData: asObject(snapshot.widget_data) as Record<string, unknown>,
      scope: { params: asObject(snapshot.params), outputs: asObject(snapshot.outputs) },
      title
    });
    rendered = await renderDocumentPdf({ html, paper, title });
  } catch {
    // Renderer libraries not present yet (or browser render failed): degrade
    // to the typed pdf-lib fallback so the pipeline still produces a file.
    rendered = await renderDocumentFallbackPdf({
      title,
      paper,
      pages: fallbackPagesFromDefinition(resolvedDefinition),
      meta: `Document: ${documentId}  Snapshot: ${snapshotId}`
    });
  }
  if (input.store === false) {
    return { ...rendered, media: null, media_ref: null, snapshot };
  }
  const media = await storeMediaUpload(orgId, {
    ownerType: "document",
    ownerId: documentId,
    slot: `pdf_${snapshotId}`,
    collection: "documents",
    scope: "document",
    fileName: rendered.fileName,
    contentType: "application/pdf",
    bytes: rendered.bytes,
    metadata: {
      document_id: documentId,
      snapshot_id: snapshotId,
      source: "documents_api"
    },
    thumbnails: false,
    compression: false
  });
  const mediaRef = {
    kind: "media_reference",
    media_id: cleanText(media.id),
    variant: "original",
    file_name: cleanText(media.file_name),
    content_type: cleanText(media.content_type),
    size_bytes: Number(media.size_bytes || rendered.bytes.length)
  };
  const now = nowIso();
  const stored = snapshot;
  await withSigningLock(orgId, documentId, async () => {
    const latest = await readDocumentInstance(orgId, documentId);
    const recorded = await saveDocumentInstance(orgId, documentId, {
      ...latest,
      pdf: {
        ...asObject(latest.pdf),
        latest_media_id: cleanText(media.id),
        latest_media_ref: mediaRef,
        latest_snapshot_id: snapshotId,
        page_count: rendered.pageCount,
        generated_at: now
      },
      updated_at: now
    });
    // Recording the file is not an edit: a snapshot that was current stays current.
    const current = Number(stored.document_revision || 0) === Number(latest.revision || 0) && cleanText(deliveryState(latest.delivery).current_snapshot_id) === snapshotId;
    await saveDocumentSnapshot(orgId, snapshotId, {
      ...stored,
      ...(current ? { document_revision: Number(recorded.revision || 0) } : {}),
      pdf: { media_id: cleanText(media.id), media_ref: mediaRef, page_count: rendered.pageCount, generated_at: now },
      updated_at: now
    });
  });
  return { ...rendered, media, media_ref: mediaRef, snapshot };
}

/**
 * PDF for a Doc Studio folder item (marketing materials). No instance or
 * snapshot machinery — folder items are unversioned, so the raw definition
 * renders through the same harness `generateDocumentPdf` uses, with an empty
 * scope (marketing docs declare no params/outputs). Never stored.
 */
export async function generateFolderItemPdf(orgId: string, itemId: string) {
  const item = await readDocumentFolderItem(orgId, itemId);
  if (!["document", "visual_document"].includes(cleanText(item.item_type))) {
    throw badRequest("document_folder_item_not_renderable", "Only designed documents can export a PDF; uploads download their original file.");
  }
  const definition = asObject(item.definition);
  if (!Object.keys(definition).length) {
    throw badRequest("document_folder_item_empty", "This item has no content to render yet.");
  }
  const paper = FMDocModel.paperDimensions(definition);
  const title = cleanText(item.name) || "Document";
  try {
    const html = await buildRenderHarnessHtml({
      resolved_definition: definition,
      language_snapshot: await companyDocumentLanguage(orgId),
      theme: {},
      themeContext: { branding: await organizationBranding(orgId, "default") },
      widgetData: {},
      scope: { params: {}, outputs: {} },
      title
    });
    return await renderDocumentPdf({ html, paper, title });
  } catch {
    return await renderDocumentFallbackPdf({
      title,
      paper,
      pages: fallbackPagesFromDefinition(definition),
      meta: `Folder item: ${itemId}`
    });
  }
}

export async function readDocumentPdfFile(orgId: string, documentId: string, mediaId = "", snapshotId = "") {
  const document = await readDocumentInstance(orgId, documentId);
  const signingSnapshotId = snapshotId || cleanText(asObject(document.delivery).current_snapshot_id);
  const signingPackage = signingSnapshotId ? await packageForSnapshot(orgId, signingSnapshotId) : null;
  if (signingPackage?.final_pdf || signingPackage?.review_pdf) return (await signingPdf(orgId, signingSnapshotId))!;
  const pdf = asObject(document.pdf);
  let resolvedMediaId = cleanText(mediaId);
  if (!resolvedMediaId && !cleanText(snapshotId) && cleanText(pdf.latest_snapshot_id)) {
    // The latest PDF of a document not delivered yet is of the document as it is now.
    const latest = await readDocumentSnapshot(orgId, cleanText(pdf.latest_snapshot_id)).catch(() => null);
    if (latest && snapshotOutdated(document, latest)) {
      const generated = await generateDocumentPdf(orgId, documentId, { store: true }, null);
      return { contentType: "application/pdf", fileName: generated.fileName, bytes: generated.bytes };
    }
  }
  if (!resolvedMediaId && cleanText(snapshotId)) {
    const snapshot = await readDocumentSnapshot(orgId, cleanText(snapshotId)).catch(() => null);
    resolvedMediaId = cleanText(asObject(asObject(snapshot).pdf).media_id);
  }
  if (!resolvedMediaId) resolvedMediaId = cleanText(pdf.latest_media_id || asObject(pdf.latest_media_ref).media_id);
  if (!resolvedMediaId) {
    const generated = await generateDocumentPdf(orgId, documentId, { store: true }, null);
    return { contentType: "application/pdf", fileName: generated.fileName, bytes: generated.bytes };
  }
  const file = await readMediaFile(orgId, resolvedMediaId, "original");
  return { contentType: file.contentType || "application/pdf", fileName: file.fileName, bytes: file.bytes };
}

export async function readPublicDocumentPdfFile(publicToken: string) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const retained = await signingPdf(found.orgId, cleanText(found.snapshot.id));
  if (retained) return retained;
  const pdf = asObject(found.snapshot.pdf);
  const mediaId = cleanText(pdf.media_id || asObject(pdf.media_ref).media_id);
  if (mediaId) {
    const file = await readMediaFile(found.orgId, mediaId, "original");
    return { contentType: file.contentType || "application/pdf", fileName: file.fileName, bytes: file.bytes };
  }
  const generated = await generateDocumentPdf(found.orgId, cleanText(found.snapshot.document_id), {
    snapshot_id: cleanText(found.snapshot.id),
    store: true
  }, null);
  return { contentType: "application/pdf", fileName: generated.fileName, bytes: generated.bytes };
}

// ---------------------------------------------------------------------------
// Outputs, views, public workflow
// ---------------------------------------------------------------------------

function outputEvidence(clientEvidence: JsonObject, audit: JsonObject, occurredAt: string) {
  return compactObject({
    captured_at: occurredAt,
    ip_address: cleanText(audit.ip_address),
    user_agent: cleanText(audit.user_agent),
    accept_language: cleanText(audit.accept_language),
    referrer: cleanText(audit.referrer),
    forwarded_for: cleanText(audit.forwarded_for),
    request_id: cleanText(audit.request_id),
    path: cleanText(clientEvidence.path),
    href: cleanText(clientEvidence.href),
    timezone: cleanText(clientEvidence.timezone),
    locale: cleanText(clientEvidence.locale),
    capture_mode: cleanText(clientEvidence.capture_mode),
    witnessed_by_user_id: cleanText(clientEvidence.witnessed_by_user_id),
    device: compactObject(asObject(clientEvidence.device)),
    viewport: compactObject(asObject(clientEvidence.viewport)),
    geolocation: compactObject(asObject(clientEvidence.geolocation || clientEvidence.geo)),
    approximate_location: compactObject(asObject(audit.geo))
  });
}

function normalizeOutputValue(def: JsonObject, value: unknown, evidence: JsonObject, occurredAt: string): unknown {
  if (cleanText(def.type) === "signature") {
    const signature = asObject(value);
    return compactObject({
      type: cleanText(signature.type || "typed") || "typed",
      text: cleanText(signature.text || signature.signer_name),
      signer_name: cleanText(signature.signer_name || signature.text),
      style: cleanText(signature.style || "style-classic") || "style-classic",
      image_data: cleanText(signature.image_data || signature.imageData || signature.data_url || signature.dataUrl),
      signed_at: cleanText(signature.signed_at) || occurredAt,
      evidence
    });
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...asObject(value), recorded_at: occurredAt, ...(Object.keys(evidence).length ? { evidence } : {}) };
  }
  return value;
}

function documentPaymentTransactionId(documentId: string, outputKey: string) {
  return `payment_doc_${`${documentId}_${outputKey}`.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 140)}`;
}

/** The payment already recorded for a document's payment output: by an earlier try, or by the checkout the browser just paid. */
async function recordedDocumentPayment(orgId: string, document: JsonObject, outputKey: string, submitted: JsonObject, surface: "public" | "internal" | "field"): Promise<JsonObject | null> {
  const documentId = cleanText(document.id);
  const projectId = cleanText(document.project_id);
  const outputRef = `${documentId}:${outputKey}`;
  const paymentId = documentPaymentTransactionId(documentId, outputKey);
  const paymentsStorage = await import("../payments/storage.js");
  const existing = await readDocument(orgId, paymentsStorage.PAYMENT_TRANSACTION_COLLECTION, paymentId).catch(() => null);
  if (existing) return asObject(asObject(existing).data);
  const priorProviderCharge = projectId
    ? (await paymentsStorage.listProjectPayments(orgId, projectId, { skipFlag: true }).catch(() => []))
      .find((payment) => cleanText(asObject(payment.metadata).document_output_id) === outputRef)
    : null;
  if (priorProviderCharge) return priorProviderCharge;
  const checkoutId = cleanText(submitted.checkout_id);
  if (checkoutId) {
    const { checkoutStatusView } = await import("../payments/intake.js");
    const checkout = await checkoutStatusView(orgId, checkoutId).catch(() => null);
    const recorded = checkout?.status === "succeeded" && checkout.recorded_payment_id
      ? asObject(asObject(await readDocument(orgId, paymentsStorage.PAYMENT_TRANSACTION_COLLECTION, checkout.recorded_payment_id).catch(() => null)).data)
      : null;
    if (recorded && cleanText(asObject(recorded.metadata).document_output_id) === outputRef) return recorded;
  }
  // Staff and field surfaces may attach a payment already recorded for this
  // job (cash or check taken in person, or a charge they just ran).
  const attachedPaymentId = cleanText(submitted.payment_id);
  if (attachedPaymentId && surface !== "public") {
    const attached = asObject(asObject(await readDocument(orgId, paymentsStorage.PAYMENT_TRANSACTION_COLLECTION, attachedPaymentId).catch(() => null)).data);
    if (cleanText(attached.id) && cleanText(attached.project_id) === projectId && cleanText(attached.direction) === "inbound") return attached;
  }
  return null;
}

/**
 * Phase 0 gap fix: the public document-payment path used to emit
 * document.payment.received without ever writing a payment_transactions row.
 * The submitted envelope must carry a tokenized (or saved) payment method and
 * its checkout; the charge runs through the SAME provider charge path the
 * intake modal uses. Nothing is recorded as paid without a charge.
 *
 * Idempotent per output: keyed by `${documentId}:${outputKey}` — guarded by a
 * metadata.document_output_id lookup and by the checkout's recorded payment,
 * so replayed outputs never double-create (or double-charge). The charge
 * normally happens before the document's signing transaction (see
 * chargeDocumentPaymentBeforeLock); the locked step then finds it here.
 */
async function recordDocumentPaymentTransaction(
  orgId: string,
  document: JsonObject,
  params: JsonObject,
  outputKey: string,
  submitted: JsonObject,
  amountCents: number,
  ctx?: PlatformAuthContext | null,
  target: { obligation_ids: string[]; hold?: boolean } | null = null,
  surface: "public" | "internal" | "field" = "public"
): Promise<JsonObject | null> {
  const amount = Math.max(0, Math.round(amountCents));
  if (amount <= 0) return null;
  const documentId = cleanText(document.id);
  const projectId = cleanText(document.project_id);
  const outputRef = `${documentId}:${outputKey}`;
  const paymentId = documentPaymentTransactionId(documentId, outputKey);
  const paymentsStorage = await import("../payments/storage.js");
  const prior = await recordedDocumentPayment(orgId, document, outputKey, submitted, surface);
  if (prior) return prior;
  const entities = await documentScopeEntities(orgId, document, params)
    .catch(() => ({ project: {} as JsonObject, customer: {} as JsonObject, org: {} as JsonObject }));
  const customer = asObject(entities.customer);
  const contactRef = {
    ...(cleanText(customer.id) ? { id: cleanText(customer.id) } : {}),
    ...(cleanText(customer.name) ? { name: cleanText(customer.name) } : {}),
    ...(cleanText(customer.email) ? { email: cleanText(customer.email).toLowerCase() } : {})
  };
  const paymentCtx = {
    userId: ctx?.userId || "document_public",
    branchId: cleanText(document.branch_id || "default") || "default"
  } as unknown as PlatformAuthContext;
  const metadata: JsonObject = {
    document_id: documentId,
    document_output_key: outputKey,
    document_output_id: outputRef,
    source: "document_engine"
  };
  const token = cleanText(submitted.payment_method_id);
  const savedMethodId = cleanText(submitted.saved_payment_method_id || submitted.saved_method_id);
  if (!token && !savedMethodId) {
    // Nothing is recorded as paid without a charge behind it.
    const { paymentsReadiness, PaymentsNotReadyError } = await import("../payments/readiness.js");
    const readiness = await paymentsReadiness(orgId);
    if (!readiness.ready) throw new PaymentsNotReadyError(readiness);
    throw badRequest("payment_not_completed", "Enter your payment details to pay.");
  }
  const { recordProviderChargedPayment } = await import("../payments/intake.js");
  const charged = await recordProviderChargedPayment(orgId, null, {
    amount_cents: amount,
    payment_method_id: token,
    saved_method_id: token ? "" : savedMethodId,
    checkout_id: cleanText(submitted.checkout_id),
    checkout_context: cleanText(submitted.checkout_id) ? { document_id: documentId, output_key: outputKey } : undefined,
    channel: surface === "field" ? "field" : surface === "internal" ? "staff" : "portal",
    initiated_by: "customer",
    billing_details: asObject(submitted.billing_details),
    method: cleanText(submitted.payment_method || submitted.method),
    project_id: projectId,
    branch_id: cleanText(document.branch_id || "default") || "default",
    save_payment_method: submitted.save_payment_method === true,
    // The document's authoritative pricing already carries its own
    // processing-fee rows; never stack the org surcharge on top.
    apply_surcharge: false,
    contact_ref: contactRef,
    invoice_id: cleanText(document.number || document.document_number || params.invoice_number) || documentId,
    payment: {
      kind: "customer_payment",
      currency: "USD",
      metadata,
      allocation_mode: "document_payment",
      ...(target?.obligation_ids.length ? { allocation_obligation_ids: target.obligation_ids } : {}),
      ...(target?.hold ? { allocate: false } : {}),
      ...(target?.obligation_ids[0] ? { obligation_id: target.obligation_ids[0] } : {})
    }
  }, paymentCtx);
  return asObject(charged.payment);
}

/**
 * What a payment output on this document charges right now: the open
 * invoice/obligation balance when the document is tied to one, else the
 * deposit or first scheduled amount under the document's own pricing.
 * Client-sent totals are never trusted. A fixed deposit param wins.
 */
export async function documentPaymentDue(orgId: string, documentId: string, document: JsonObject, params: JsonObject, submitted: JsonObject, paid = false) {
  // deposit_cents is ALREADY cents (currency param) — no dollar conversion.
  const depositCents = Math.max(0, Math.round(Number(params.deposit_cents) || 0));
  const hasPaymentSchedule = normalizeScheduleRows(params.payment_schedule).length > 0;
  const hasPricingBasis = asArray(params.scope_items).length > 0 || depositCents > 0 || hasPaymentSchedule;
  const target = paid ? null : await documentPaymentTarget(orgId, documentId);
  let value: JsonObject = {};
  let taxCents: number | undefined;
  if (target && target.amount_cents !== null) {
    if (target.amount_cents <= 0) throw conflict("document_nothing_due", "Nothing is due on this document.");
    value = { amount_cents: target.amount_cents };
  } else if (hasPricingBasis) {
    const pricing = await documentCheckoutPricing(orgId, document, params, {
      payment_method: submitted.payment_method ?? submitted.method,
      processing_fee_percent: submitted.processing_fee_percent
    }).catch(() => null);
    if (pricing) {
      const scheduleRows = normalizeScheduleRows(params.payment_schedule);
      // Percentage obligations divide the signed contract value, not a
      // payment-method-adjusted checkout total. This is the same basis used
      // by ensureReceivablesForSignedDocument, keeping preview, capture and
      // the eventual obligation ledger identical.
      const scopeSubtotalCents = Math.max(0,
        Math.round(Number(pricing.totals.subtotal_cents || 0))
        - Math.round(Number(pricing.totals.adjustments_cents || 0))
      );
      const taxPercent = Math.max(0, Number(params.tax_percent) || 0);
      const contractTotalCents = scheduleRows.length
        ? scopeSubtotalCents + Math.round(scopeSubtotalCents * taxPercent / 100)
        : Math.max(0, pricing.totals.total_cents);
      const scheduled = resolveScheduleItems(scheduleRows, {
        total_cents: contractTotalCents
      });
      const scheduledDue = scheduled.find((item) => item.due_rule === "on_signature" && item.amount_cents > 0)
        || scheduled.find((item) => item.payment_kind === "deposit" && item.amount_cents > 0)
        || scheduled.find((item) => item.amount_cents > 0);
      const authoritativeCents = depositCents > 0
        ? depositCents
        : (scheduledDue?.amount_cents || contractTotalCents);
      // The tax inside a full-total charge (Level 2 data for the card networks).
      if (authoritativeCents === contractTotalCents && taxPercent > 0) taxCents = Math.round(scopeSubtotalCents * taxPercent / 100);
      value = {
        amount_cents: authoritativeCents,
        pricing_totals: pricing.totals,
        checkout: pricing.checkout
      };
    }
  }
  // Partly or fully paid another way since it was signed: only what is left can be asked for.
  if (target?.open_cents !== undefined) {
    if (target.open_cents <= 0) throw conflict("document_nothing_due", "Nothing is due on this document.");
    const priced = Math.round(Number(value.amount_cents) || 0);
    if (priced > target.open_cents) { value = { ...value, amount_cents: target.open_cents }; taxCents = undefined; }
  }
  return { value, target, amount_cents: Math.max(0, Math.round(Number(value.amount_cents) || 0)), tax_cents: taxCents };
}

/** The job site's ZIP code (ship-to for Level 2 card data), when the address has one. */
function addressZip(...values: unknown[]) {
  for (const value of values) {
    const text = typeof value === "string" ? value : cleanText(asObject(value).postal_code || asObject(value).zip || asObject(value).zip_code);
    const match = cleanText(text).match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/);
    if (match) return match[1];
  }
  return "";
}

/**
 * Opens a processor checkout for a payment output over the customer's
 * document link. The amount is the document's, never the browser's; the
 * returned client secret is what the secure card or bank element pays.
 */
export async function publicDocumentPaymentCheckout(publicToken: string, input: JsonObject) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const orgId = found.orgId;
  const documentId = cleanText(found.snapshot.document_id);
  const document = await readDocumentInstance(orgId, documentId);
  const outputKey = cleanText(input.output_key);
  const def = asObject(asObject(document.output_defs)[outputKey]);
  if (cleanText(def.type) !== "payment") throw badRequest("document_payment_output_required", "This document has no payment to make.");
  const capabilityState = await documentCapabilityState(orgId);
  if (!documentCapabilityEnabled(capabilityState, DOCUMENT_CAPABILITIES.payments) || !documentCapabilityEnabled(capabilityState, DOCUMENT_CAPABILITIES.portalPayments)) {
    throw forbidden("document_feature_disabled", "Online payments are not available on this document.");
  }
  const existingOutput = asObject(asObject(document.outputs)[outputKey]);
  if (cleanText(asObject(existingOutput.value).payment_id)) throw conflict("document_already_paid", "This payment was already made.");
  const params = asObject(document.params);
  const method = cleanText(input.method || input.payment_method) || "card";
  const due = await documentPaymentDue(orgId, documentId, document, params, { payment_method: method });
  if (due.amount_cents <= 0) throw conflict("document_nothing_due", "Nothing is due on this document.");
  const entities = await documentScopeEntities(orgId, document, params)
    .catch(() => ({ project: {} as JsonObject, customer: {} as JsonObject, org: {} as JsonObject }));
  const customer = asObject(entities.customer);
  const project = asObject(entities.project);
  const { prepareCheckout } = await import("../payments/intake.js");
  const { view } = await prepareCheckout(orgId, {
    amount_cents: due.amount_cents,
    method,
    channel: "portal",
    initiated_by: "customer",
    // The document's own pricing carries any processing-fee rows.
    apply_surcharge: false,
    project_id: cleanText(document.project_id),
    branch_id: cleanText(document.branch_id || "default") || "default",
    contact_ref: {
      ...(cleanText(customer.id) ? { id: cleanText(customer.id) } : {}),
      ...(cleanText(customer.name) ? { name: cleanText(customer.name) } : {}),
      ...(cleanText(customer.email) ? { email: cleanText(customer.email).toLowerCase() } : {})
    },
    invoice_id: cleanText(document.number || document.document_number || params.invoice_number) || documentId,
    description: cleanText(document.title || document.name).slice(0, 200),
    tax_cents: due.tax_cents,
    ship_to_zip: addressZip(project.address, project.zip, project.postal_code, asObject(project.location).address),
    context: { document_id: documentId, output_key: outputKey }
  });
  return { checkout: view };
}

export async function recordDocumentOutput(
  orgId: string,
  documentId: string,
  key: string,
  input: JsonObject,
  audit: JsonObject = {},
  ctx?: PlatformAuthContext | null,
  options: { snapshotId?: string; surface?: "public" | "internal" | "field"; publicToken?: string; imported?: boolean } = {}
) {
  if (options.publicToken) (await import("./preview-links.js")).refusePreviewDocumentToken(options.publicToken);
  const outputType = cleanText(asObject(asObject((await readDocumentInstance(orgId, documentId)).output_defs)[key]).type);
  return withDocumentChange({ cut: outputType === "signature" ? "sign" : outputType === "payment" ? "payment" : "response", documentId, userId: ctx?.userId, actorLabel: ctx ? "" : "customer" },
    () => recordDocumentOutputInChange(orgId, documentId, key, input, audit, ctx, options));
}
async function recordDocumentOutputInChange(orgId: string, documentId: string, key: string, input: JsonObject, audit: JsonObject, ctx: PlatformAuthContext | null | undefined, options: { snapshotId?: string; surface?: "public" | "internal" | "field"; publicToken?: string; imported?: boolean }) {
  const current = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, current);
  if (asObject(input.value).__signing) input = { ...input, ...asObject(asObject(input.value).__signing) };
  if (cleanText(asObject(asObject(current.output_defs)[key]).type) === "signature") {
    if (options.imported) throw forbidden("signature_import_protocol_required", "Import signed originals through the retained-upload review process.");
    const access = options.publicToken ? await publicSigningAccess(options.publicToken) : ctx ? options.surface === "field" ? await presentedSigningAccess(orgId, documentId, key, ctx) : await internalSigningAccess(orgId, documentId, cleanText(input.signer_id), ctx) : null;
    if (!access || access.pkg.organization_id !== orgId || access.pkg.document_id !== documentId) throw forbidden("signature_invitation_required", "Use an assigned signing invitation or account.");
    const accepted = await acceptSigning(access, key, input, audit);
    await syncProjectSignatureRequirements(orgId, cleanText(current.project_id)).catch(() => null);
    return { document: accepted.document, snapshot: await readDocumentSnapshot(orgId, access.pkg.snapshot_id), status: cleanText(accepted.document.status), receipt: accepted.receipt };
  }
  await chargeDocumentPaymentBeforeLock(orgId, current, key, input, audit, ctx, options);
  return withSigningLock(orgId, documentId, () => recordDocumentOutputLocked(orgId, documentId, key, input, audit, ctx, options));
}

/**
 * A payment output is charged before the document's signing transaction
 * starts. On Postgres everything written inside that transaction rolls back
 * when it throws, so a charge made inside it could lose its checkout attempt
 * (a decline, then another card, replayed the first attempt) or, worse, its
 * payment record while the processor kept the money. Out here the checkout
 * and the payment commit on their own; the locked step re-checks everything
 * and attaches the payment through recordDocumentPaymentTransaction's lookup.
 * Anything the locked step would refuse is left for it to refuse, uncharged.
 */
async function chargeDocumentPaymentBeforeLock(orgId: string, document: JsonObject, key: string, input: JsonObject, audit: JsonObject, ctx: PlatformAuthContext | null | undefined, options: { snapshotId?: string; surface?: "public" | "internal" | "field"; imported?: boolean }) {
  const outputKey = cleanText(key);
  const def = asObject(asObject(document.output_defs)[outputKey]);
  const submitted = asObject(input.value);
  if (cleanText(def.type) !== "payment" || options.imported) return;
  if (!cleanText(submitted.payment_method_id) && !cleanText(submitted.saved_payment_method_id || submitted.saved_method_id)) return;
  if (!cleanText(submitted.payment_method || submitted.method || asObject(submitted.checkout).payment_method)) return;
  if (["void", "declined", "expired"].includes(cleanText(document.status))) return;
  if (options.snapshotId && options.snapshotId !== deliveryState(document.delivery).current_snapshot_id) return;
  const surface = options.surface || (ctx ? "internal" : "public");
  const capabilities = await documentCapabilityState(orgId);
  const capability = documentOutputCapability(def);
  if (capability && !documentCapabilityEnabled(capabilities, capability)) return;
  if (surface === "public" && capability === DOCUMENT_CAPABILITIES.payments && !documentCapabilityEnabled(capabilities, DOCUMENT_CAPABILITIES.portalPayments)) return;
  if (await recordedDocumentPayment(orgId, document, outputKey, submitted, surface)) return;
  const now = nowIso();
  const params = asObject(document.params);
  const due = await documentPaymentDue(orgId, cleanText(document.id), document, params, submitted);
  const value = { ...asObject(normalizeOutputValue(def, input.value, outputEvidence(asObject(input.evidence), audit, now), now)), ...due.value };
  const amountCents = Math.max(0, Math.round(Number(asObject(value).amount_cents ?? submitted.amount_cents) || 0));
  await recordDocumentPaymentTransaction(orgId, document, params, outputKey, submitted, amountCents, ctx, due.target, surface);
}

async function recordDocumentOutputLocked(orgId: string, documentId: string, key: string, input: JsonObject, audit: JsonObject, ctx: PlatformAuthContext | null | undefined, options: { snapshotId?: string; surface?: "public" | "internal" | "field"; publicToken?: string; imported?: boolean }) {
  const document = await readDocumentInstance(orgId, documentId);
  const currentStatus = cleanText(document.status);
  if (["void", "declined", "expired"].includes(currentStatus)) {
    throw conflict("document_not_active", `This document is ${currentStatus} and can no longer accept signatures, payments, or other responses.`);
  }
  const outputDefs = asObject(document.output_defs);
  const outputKey = cleanText(key);
  const def = asObject(outputDefs[outputKey]);
  const surface = options.surface || (ctx ? "internal" : "public");
  if (!Object.keys(def).length) throw badRequest("document_output_unknown", `The document does not declare an output named '${outputKey}'.`);
  if (options.snapshotId && options.snapshotId !== deliveryState(document.delivery).current_snapshot_id) throw conflict("document_snapshot_superseded", "This response belongs to an older document revision.");
  if (cleanText(def.type) !== "payment") {
    await assertSigningEditable(orgId, documentId);
    if (isLockedSigned(document)) throw conflict("document_locked_signed", "Signed document responses cannot be replaced.");
  }
  if (!Object.keys(def).length) {
    throw badRequest("document_output_unknown", `The document does not declare an output named '${outputKey}'.`);
  }
  // Party enforcement: outputs declared for the company (signer: "internal")
  // can never be recorded through the customer's public link. Internal and
  // field (witnessed in-person) surfaces may record either party.
  const outputCapabilityState = await documentCapabilityState(orgId);
  const outputCapability = documentOutputCapability(def);
  if (options.imported) throw forbidden("signature_import_protocol_required", "Import signed originals through the retained-upload review process.");
  if (outputCapability) {
    if (!documentCapabilityEnabled(outputCapabilityState, outputCapability)) {
      throw forbidden("document_feature_disabled", `The '${outputCapability}' capability is disabled for this organization.`, { capability: outputCapability });
    }
  }
  if (surface === "public" && outputCapability === DOCUMENT_CAPABILITIES.payments
    && !documentCapabilityEnabled(outputCapabilityState, DOCUMENT_CAPABILITIES.portalPayments)) {
    throw forbidden("document_feature_disabled", "Customer-portal payments are disabled for this organization.", { capability: DOCUMENT_CAPABILITIES.portalPayments });
  }
  if (surface === "public" && cleanText(def.type) === "signature" && cleanText(def.signer) === "internal") {
    throw forbidden("document_output_company_only", "This signature must be completed by the company and cannot be recorded through the customer link.");
  }
  const now = nowIso();
  const evidence = outputEvidence(asObject(input.evidence), audit, now);
  let value = normalizeOutputValue(def, input.value, evidence, now);
  let params = asObject(document.params);
  // Payment outputs (mock deposit/payment path): the charged amount is
  // recomputed server-side through the same conditional-pricing evaluation
  // as the public preview — client-sent totals are never trusted. A fixed
  // deposit param wins; otherwise the effective document total under the
  // submitted payment method is authoritative.
  if (cleanText(def.type) === "payment") {
    const submitted = asObject(input.value);
    const submittedMethod = cleanText(submitted.payment_method || submitted.method || asObject(submitted.checkout).payment_method);
    if (!submittedMethod) {
      throw badRequest("payment_not_completed", "Choose a payment method and complete checkout before recording this payment.");
    }
    // Paid just now, outside this lock: the ledger already counts it, so what is left is not what was paid.
    const paid = await recordedDocumentPayment(orgId, document, outputKey, submitted, surface);
    const due = await documentPaymentDue(orgId, documentId, document, params, submitted, !!paid);
    value = { ...asObject(value), ...due.value };
    // Record the real money movement (the processor charge) BEFORE the
    // output persists, so a declined charge fails the output and a recorded
    // payment always has a payment_transactions row behind it.
    const paymentAmountCents = Math.max(0, Math.round(Number(asObject(value).amount_cents ?? submitted.amount_cents) || 0));
    const paymentTransaction = paid ?? await recordDocumentPaymentTransaction(orgId, document, params, outputKey, submitted, paymentAmountCents, ctx, due.target, surface);
    if (paymentTransaction) {
      value = {
        ...asObject(value),
        amount_cents: Math.max(0, Math.round(Number(paymentTransaction.amount_cents || paymentAmountCents))),
        payment_id: cleanText(paymentTransaction.id),
        ...(cleanText(paymentTransaction.provider) ? { provider: cleanText(paymentTransaction.provider) } : {})
      };
    }
  }
  // Option groups (spec 10.3): recording outputs.option_choice solidifies the
  // chosen option — params.scope_items derive from its items (write-through
  // so receivables/signing use the pick) while proposal_options stay intact.
  let solidifiedOptionId = "";
  if (outputKey === "option_choice") {
    const rawChoice = input.value;
    const choiceId = typeof rawChoice === "string"
      ? cleanText(rawChoice)
      : cleanText(asObject(rawChoice).value ?? asObject(rawChoice).id ?? asObject(rawChoice).option_id);
    // Slot-built documents (three-option workflow) synthesize the option list
    // from params.option_a_items/... exactly like resolution does.
    const optionList = normalizedProposalOptions(params).map(asObject);
    const chosen = optionList.find((option) => cleanText(option.id) === choiceId)
      || optionList.find((option) => cleanText(option.label) === choiceId);
    if (chosen && Array.isArray(chosen.items)) {
      params = { ...params, scope_items: cloneJson(chosen.items) };
      solidifiedOptionId = cleanText(chosen.id) || choiceId;
    }
  }
  // Selection groups: recording a select output that carries group picks
  // (choice_group / doc.line_items "selections") solidifies the flags onto
  // params.scope_items so the AUTHORITATIVE pricing — and the receivables the
  // signature mints — reflect what the customer chose, regardless of which
  // surface recorded it.
  let solidifiedSelections = false;
  if (cleanText(def.type) === "select" && outputKey !== "option_choice" && asArray(params.scope_items).length) {
    const raw = asObject(input.value);
    const hasSelectionShape = (raw.selections && typeof raw.selections === "object")
      || asArray(raw.selected_ids).length > 0
      || cleanText(def.applies) === "scope_selections";
    if (hasSelectionShape) {
      const nextItems = applyScopeSelections(asArray(params.scope_items), input.value);
      if (JSON.stringify(nextItems) !== JSON.stringify(params.scope_items)) {
        params = { ...params, scope_items: nextItems };
        solidifiedSelections = true;
      }
    }
  }
  const outputs = { ...asObject(document.outputs), [outputKey]: value };
  const wasSigned = isLockedSigned(document);
  const effectiveOutputDefs = outputDefs;
  const signaturePackage = await packageForSnapshot(orgId, cleanText(deliveryState(document.delivery).current_snapshot_id));
  const signatureAuthority = !Object.keys(signatureDefinitions(effectiveOutputDefs)).length || signaturePackage?.status === "completed";
  const signedNow = signatureAuthority && FMDocModel.requiredOutputsSatisfied(effectiveOutputDefs, outputs);
  const completedNow = signedNow && FMDocModel.requiredOutputsSatisfied(effectiveOutputDefs, outputs, "completed");
  let status = cleanText(document.status) as DocumentStatus;
  if (signedNow) status = advanceStatus(status, "signed");
  if (completedNow) status = advanceStatus(status, "completed");
  const updated = await saveDocumentInstance(orgId, documentId, {
    ...document,
    params,
    outputs,
    status,
    delivery: {
      ...deliveryState(document.delivery),
      ...(signedNow && !wasSigned ? { signed_at: now } : {})
    },
    updated_at: now
  });
  // Freeze the output into the current snapshot as well.
  const snapshotId = cleanText(options.snapshotId || deliveryState(document.delivery).current_snapshot_id);
  let snapshot: JsonObject | null = null;
  if (snapshotId) {
    snapshot = await readDocumentSnapshot(orgId, snapshotId).catch(() => null);
    if (snapshot) {
      let nextSnapshot: JsonObject = {
        ...snapshot,
        outputs: { ...asObject(snapshot.outputs), [outputKey]: value },
        status,
        evidence: { ...asObject(snapshot.evidence), [outputKey]: evidence },
        // Solidified choices must reach the snapshot too: receivables price
        // from "what the customer saw and signed", which is the snapshot.
        ...(solidifiedOptionId || solidifiedSelections ? { params: cloneJson(params) } : {}),
        updated_at: now
      };
      // Hybrid customer experiences intentionally build the final document
      // from the preceding workflow. Until the required outputs are signed,
      // re-resolve the sent snapshot after a selection so the document stage
      // reflects the customer's just-solidified scope instead of the stale
      // pre-workflow preview.
      const presentation = normalizeCustomerDocumentPresentation(
        asObject(updated.metadata).customer_presentation,
        cleanText(updated.document_type)
      );
      if ((solidifiedOptionId || solidifiedSelections) && presentation.mode === "hybrid" && !signedNow) {
        const refreshed = await resolveDocumentInstance(orgId, updated, {
          target: "static",
          snapshot: { ...snapshot, public_token: cleanText(snapshot.public_token) }
        });
        nextSnapshot = {
          ...nextSnapshot,
          resolved_definition: cloneJson(refreshed.resolved_definition),
          widget_data: cloneJson(refreshed.widget_data),
          sources: cloneJson(refreshed.sources || {}),
          theme: cloneJson(refreshed.theme),
          theme_vars: cloneJson(refreshed.theme_vars),
          params: cloneJson(params)
        };
      }
      snapshot = await saveDocumentSnapshot(orgId, snapshotId, nextSnapshot);
    }
  }
  await recordDocumentEvent(orgId, updated, "document.output.recorded", {
    output_key: outputKey,
    output_type: cleanText(def.type),
    snapshot_id: snapshotId,
    ...(solidifiedOptionId ? { option_id: solidifiedOptionId, solidified: true } : {})
  }, ctx);
  if (cleanText(def.type) === "payment") {
    await recordDocumentEvent(orgId, updated, "document.payment.received", {
      output_key: outputKey,
      snapshot_id: snapshotId,
      ...(cleanText(asObject(value).payment_id) ? { payment_id: cleanText(asObject(value).payment_id) } : {})
    }, ctx);
  }
  if (signedNow && !wasSigned) {
    await recordDocumentEvent(orgId, updated, "document.signed", { snapshot_id: snapshotId, output_key: outputKey }, ctx);
  }
  if (completedNow && cleanText(document.status) !== "completed" && status === "completed") {
    await recordDocumentEvent(orgId, updated, "document.completed", { snapshot_id: snapshotId }, ctx);
  }
  await syncProjectSignatureRequirements(orgId, cleanText(updated.project_id)).catch(() => null);
  return { document: updated, snapshot, status };
}

export async function recordPublicDocumentView(publicToken: string, input: JsonObject, audit: JsonObject = {}) {
  const found = await findPublicDocumentSnapshot(publicToken);
  return withDocumentChange({ cut: "view", documentId: cleanText(found.snapshot.document_id), actorLabel: "customer" }, () => withSigningLock(found.orgId, cleanText(found.snapshot.document_id), () => recordPublicDocumentViewLocked(publicToken, input, audit)));
}
async function recordPublicDocumentViewLocked(publicToken: string, input: JsonObject, audit: JsonObject) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const now = nowIso();
  const snapshot = found.snapshot;
  const documentId = cleanText(snapshot.document_id);
  const document = await readDocumentInstance(found.orgId, documentId);
  const delivery = deliveryState(document.delivery);
  const status = advanceStatus(document.status, "viewed");
  const updated = await saveDocumentInstance(found.orgId, documentId, {
    ...document,
    status,
    delivery: {
      ...delivery,
      first_viewed_at: delivery.first_viewed_at || now,
      last_viewed_at: now
    },
    updated_at: now
  });
  const nextSnapshot = await saveDocumentSnapshot(found.orgId, cleanText(snapshot.id), {
    ...snapshot,
    status,
    first_viewed_at: cleanText(snapshot.first_viewed_at) || now,
    last_viewed_at: now,
    updated_at: now
  });
  if (cleanText(document.status) !== "viewed" && status === "viewed") {
    await recordDocumentEvent(found.orgId, updated, "document.viewed", {
      snapshot_id: cleanText(snapshot.id),
      session_id: cleanText(input.session_id),
      public: true,
      evidence: outputEvidence(asObject(input.metadata), audit, now)
    }, null);
  }
  return { orgId: found.orgId, document: updated, snapshot: nextSnapshot };
}

/**
 * Authoritative conditional-pricing evaluation for a checkout state (spec
 * 10.4): runs the same two-pass row evaluation as document resolution over
 * the given params, returning the flat rows, the conditional inventory, and
 * retotaled subtotal/tax/total. Both the public pricing preview and the mock
 * deposit/payment path go through here — client totals are never trusted.
 */
export async function documentCheckoutPricing(
  orgId: string,
  documentValue: JsonObject,
  paramsValue: JsonObject,
  checkoutInput: unknown,
  /** Entities a caller already loaded, when it reprices the same document repeatedly. */
  knownEntities?: { project: JsonObject; customer: JsonObject; org: JsonObject }
) {
  const params = asObject(paramsValue);
  const entities = knownEntities || await documentScopeEntities(orgId, documentValue, params)
    .catch(() => ({ project: {} as JsonObject, customer: {} as JsonObject, org: {} as JsonObject }));
  const checkout = normalizedCheckout(checkoutInput);
  const scope: JsonObject = {
    params,
    outputs: asObject(documentValue.outputs),
    checkout,
    doc: documentDocScope(documentValue),
    org: entities.org,
    project: entities.project,
    customer: entities.customer,
    now: nowIso(),
    computed: {}
  };
  const priced = enrichConditionalRows(asArray(params.scope_items), scope);
  // Seeded pricing adjustments (ACH discount / card fee / early-signing
  // discount) retotal alongside the scope rows; their percent formulas
  // reference the scope base subtotal, matching enrichLineItemParams.
  const adjustments = enrichConditionalRows(asArray(params.pricing_adjustments), scope, {
    formulaBaseCents: priced.base_subtotal_cents
  });
  // Totals mirror the seeded computed chain: subtotal = effective row sum
  // (conditional rows + adjustments included), tax from params.tax_percent,
  // total = both.
  const taxPercent = Number(params.tax_percent) || 0;
  const subtotalCents = priced.total_cents + adjustments.total_cents;
  const taxCents = Math.round(subtotalCents * taxPercent / 100);
  return {
    checkout,
    rows: [...priced.rows, ...adjustments.rows],
    conditional_rows: [...priced.conditional_rows, ...adjustments.conditional_rows],
    totals: {
      base_subtotal_cents: priced.base_subtotal_cents,
      subtotal_cents: subtotalCents,
      adjustments_cents: adjustments.total_cents,
      tax_cents: taxCents,
      total_cents: subtotalCents + taxCents
    }
  };
}

/**
 * Public pricing preview (POST /public/:token/pricing): evaluates the
 * SNAPSHOT's conditional rows + totals under the supplied checkout scope.
 * The portal pay flow calls this when the customer flips payment method —
 * this response is the authoritative preview and the basis for the
 * mock-payment/deposit amount.
 */
export async function publicDocumentPricingPreview(publicToken: string, input: JsonObject) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const document = await readDocumentInstance(found.orgId, cleanText(found.snapshot.document_id));
  const pricing = await documentCheckoutPricing(found.orgId, document, asObject(found.snapshot.params), asObject(input.checkout));
  return {
    orgId: found.orgId,
    document_id: cleanText(document.id),
    snapshot_id: cleanText(found.snapshot.id),
    ...pricing
  };
}

export async function publicDocumentPaymentSummary(orgId: string, documentValue: JsonObject) {
  const projectId = cleanText(documentValue.project_id);
  if (!projectId) return null;
  const obligations = await listProjectObligations(orgId, projectId, { skipFlag: true }).catch(() => [] as JsonObject[]);
  const inbound = obligations.filter((item) => cleanText(item.direction || "inbound") !== "outbound");
  if (!inbound.length) return null;
  const totalCents = inbound.reduce((sum, item) => sum + Math.max(0, Math.round(Number(item.amount_cents || 0))), 0);
  const paidCents = inbound.reduce((sum, item) => sum + obligationPaidCents(item), 0);
  const creditedCents = inbound.reduce((sum, item) => sum + obligationCreditedCents(item), 0);
  return {
    currency: "USD",
    total_cents: totalCents,
    paid_cents: paidCents,
    ...(creditedCents ? { credited_cents: creditedCents } : {}),
    due_cents: Math.max(0, totalCents - paidCents - creditedCents),
    obligations: inbound.map((item) => ({
      id: cleanText(item.id),
      label: cleanText(item.label || "Payment"),
      amount_cents: Math.max(0, Math.round(Number(item.amount_cents || 0))),
      allocated_cents: Math.max(0, Math.round(Number(item.allocated_cents || 0))),
      balance_due_cents: Math.max(0, Math.round(Number(item.amount_cents || 0)) - Math.round(Number(item.allocated_cents || 0))),
      due_at: cleanText(item.due_at),
      status: cleanText(item.status)
    }))
  };
}

export function publicSnapshotView(snapshot: JsonObject, token: string) {
  return {
    id: cleanText(snapshot.id),
    document_id: cleanText(snapshot.document_id),
    document_type: cleanText(snapshot.document_type),
    title: cleanText(snapshot.title || "Document"),
    status: cleanText(snapshot.status || "sent"),
    snapshot_number: Number(snapshot.snapshot_number || 0),
    resolved_definition: asObject(snapshot.resolved_definition),
    widget_data: asObject(snapshot.widget_data),
    sources: asObject(snapshot.sources),
    theme: asObject(snapshot.theme),
    theme_vars: asObject(snapshot.theme_vars),
    params: asObject(snapshot.params),
    output_defs: asObject(snapshot.output_defs),
    outputs: publicSignatureOutputs(asObject(snapshot.outputs)),
    pdf_url: token ? `/v1/documents/public/${encodeURIComponent(token)}/pdf` : "",
    portal_url: publicDocumentPortalUrl(token),
    created_at: cleanText(snapshot.created_at),
    updated_at: cleanText(snapshot.updated_at)
  };
}

// ---------------------------------------------------------------------------
// Workflow layer (contract §8): definition + state riding on the instance.
// Workflow state IS the document instance's params/outputs — steps only track
// navigation; writes flow through the existing PATCH params / outputs routes.
// ---------------------------------------------------------------------------

function normalizedWorkflowState(documentValue: JsonObject) {
  const state = asObject(documentValue.workflow_state);
  return {
    current_step: cleanText(state.current_step),
    completed_steps: asArray(state.completed_steps).map(cleanText).filter(Boolean),
    // The document's flow run (flows phase 4, decision 19), when one was recorded.
    ...(cleanText(state.run_id) ? { run_id: cleanText(state.run_id) } : {})
  };
}

/**
 * Audience filtering for a workflow definition: steps must declare the
 * audience (default: internal-only) and survive the audience's hide_steps
 * list. Customer payloads keep only their own audience config so internal
 * staging details never leak into the portal.
 */
export function filterWorkflowForAudience(definition: JsonObject, audience: "internal" | "customer" | "field") {
  const audiences = asObject(definition.audiences);
  const audienceConfig = asObject(audiences[audience]);
  const hidden = new Set(asArray(audienceConfig.hide_steps).map(cleanText).filter(Boolean));
  const steps = asArray(definition.steps).map(asObject).filter((step) => {
    if (hidden.has(cleanText(step.id))) return false;
    const declared = asArray(step.audience).map(cleanText).filter(Boolean);
    const allowed = declared.length ? declared : ["internal"];
    return allowed.includes(audience);
  });
  return { ...definition, steps: passingStops(definition, steps), audiences: { [audience]: audienceConfig } };
}

async function workflowSourcesFor(orgId: string, documentValue: JsonObject, definition: JsonObject) {
  const entities = await documentScopeEntities(orgId, documentValue, asObject(documentValue.params));
  const ctx: WidgetResolveContext = {
    organizationId: orgId,
    document: documentValue,
    params: asObject(documentValue.params),
    project: entities.project,
    services: widgetServices()
  };
  return await resolveSourcesFor(ctx, [definition]);
}

/**
 * What the words in a workflow's lines name about the customer, the company and the project ({{customer.name}}), and
 * nothing else, so the page can say them: whoever plays it holds at most the project. The customer's own page never gets
 * a note's values (notes are the team's).
 */
export async function workflowSaidWith(orgId: string, document: JsonObject, definition: JsonObject, audience: "internal" | "customer"): Promise<JsonObject> {
  const shown = asArray(definition.steps).map(asObject)
    .flatMap((step) => [...asArray(step.items), ...asArray(step.sections).flatMap((section) => asArray(asObject(section).items))]).map(asObject)
    .filter((item) => ["say", "heading", ...(audience === "internal" ? ["note"] : [])].includes(cleanText(item.kind)))
    .map((item) => `${cleanText(item.heading)} ${cleanText(item.text)}`).join(" ");
  const paths = new Set((shown.match(/\{\{[^}]*\}\}/g) || []).flatMap((gap) => gap.match(/\b(?:customer|org|project)(?:\.[A-Za-z_]\w*)+/g) || []));
  if (!paths.size) return definition;
  const entities = await documentScopeEntities(orgId, document, asObject(document.params)), said: JsonObject = {};
  for (const path of paths) {
    const keys = path.split("."), value = keys.reduce<unknown>((at, key) => asObject(at)[key], entities);
    if (typeof value !== "string" && typeof value !== "number") continue;
    let at = said;
    for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as JsonObject;
    at[keys[keys.length - 1]!] = value;
  }
  return { ...definition, said_with: said };
}

/** Internal workflow view: pinned definition + navigation state + contract. */
export async function documentWorkflowDetail(orgId: string, documentId: string) {
  const document = await readDocumentInstance(orgId, documentId);
  const ref = asObject(document.workflow_ref);
  if (!cleanText(ref.workflow_id)) {
    throw notFound("document_workflow_not_found", "This document has no workflow attached.");
  }
  const rawDefinition = await workflowDefinitionForDocument(orgId, document);
  if (!rawDefinition) {
    throw notFound("document_workflow_not_found", "The document's workflow version was not found.");
  }
  const definition = filterWorkflowByCapabilities(rawDefinition, await documentCapabilityState(orgId));
  const sources = await workflowSourcesFor(orgId, document, definition).catch(() => ({}));
  return {
    document,
    workflow_ref: { workflow_id: cleanText(ref.workflow_id), version: Number(ref.version || 0) || null },
    definition: await workflowSaidWith(orgId, document, definition, "internal").catch(() => definition),
    state: normalizedWorkflowState(document),
    contract: asObject(definition.contract),
    sources
  };
}

/** Update workflow navigation state (current step / completions). */
export async function updateDocumentWorkflowState(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  return withDocumentChange({ cut: "workflow", documentId, userId: ctx.userId }, () => withSigningLock(orgId, documentId, () => updateDocumentWorkflowStateLocked(orgId, documentId, input, ctx)));
}
async function updateDocumentWorkflowStateLocked(orgId: string, documentId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const document = await readDocumentInstance(orgId, documentId);
  if (ctx) requireDocumentDepartmentAccess(ctx, document);
  const expectedRevision = Number(input.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(document.revision || 0)) {
    throw conflict("document_revision_conflict", "Document revision does not match.");
  }
  const rawDefinition = await workflowDefinitionForDocument(orgId, document);
  if (!rawDefinition) {
    throw notFound("document_workflow_not_found", "This document has no workflow attached.");
  }
  const definition = filterWorkflowByCapabilities(rawDefinition, await documentCapabilityState(orgId));
  const steps = asArray(definition.steps).map(asObject);
  const stepIds = steps.map((step) => cleanText(step.id)).filter(Boolean);
  const requireStep = (id: string) => {
    if (!stepIds.includes(id)) {
      throw badRequest("document_workflow_step_unknown", `The workflow does not declare a step named '${id}'.`);
    }
  };
  const state = normalizedWorkflowState(document);
  let currentStep = state.current_step;
  let completed = [...state.completed_steps];
  if (Object.prototype.hasOwnProperty.call(input, "completed_steps")) {
    completed = asArray(input.completed_steps).map(cleanText).filter(Boolean);
    completed.forEach(requireStep);
  }
  const completeStep = cleanText(input.complete_step);
  if (completeStep) {
    requireStep(completeStep);
    if (!completed.includes(completeStep)) completed.push(completeStep);
    const nextIndex = stepIds.indexOf(completeStep) + 1;
    // Where a branching workflow goes next is the stepper's to say (it sends `current_step`).
    if (!hasRoutes(definition) && nextIndex > 0 && nextIndex < stepIds.length) currentStep = stepIds[nextIndex] || currentStep;
  }
  const explicitCurrent = cleanText(input.current_step);
  if (explicitCurrent) {
    requireStep(explicitCurrent);
    currentStep = explicitCurrent;
  }
  if (!currentStep && stepIds.length) currentStep = stepIds[0] || "";
  const workflowState: { current_step: string; completed_steps: string[]; run_id?: string } = { current_step: currentStep, completed_steps: completed };
  const acceptedPackage = await packageForSnapshot(orgId, cleanText(deliveryState(document.delivery).current_snapshot_id));
  for (const step of steps.filter(s => completed.includes(cleanText(s.id)))) {
    const items = [...asArray(step.items), ...asArray(step.sections).flatMap(s => asArray(asObject(s).items))].map(asObject);
    for (const item of items) {
      if (cleanText(item.kind) !== "signature" || item.required === false) continue;
      const key = cleanText(item.writes).replace(/^outputs\./, "");
      if (!acceptedPackage?.receipts[key]) throw conflict("signature_step_incomplete", "Required signatures must be accepted before completing this step.");
    }
  }

  // generate_document items: completing a step that carries one mints the
  // configured document ONCE and records its ref on this document's outputs
  // (the receipt / follow-up-document case). Idempotent per writes key;
  // generation failures never block workflow navigation.
  const newlyCompleted = completed.filter((id) => !state.completed_steps.includes(id));
  const outputs = { ...asObject(document.outputs) };
  let outputsChanged = false;
  const generatedRefs: JsonObject[] = [];
  for (const step of steps) {
    if (!newlyCompleted.includes(cleanText(step.id))) continue;
    for (const rawItem of asArray(step.items).map(asObject)) {
      if (cleanText(rawItem.kind) !== "generate_document") continue;
      const writes = cleanText(rawItem.writes);
      const key = writes.startsWith("outputs.") ? (writes.slice("outputs.".length).split(/[.[]/)[0] || "") : "";
      if (!key) continue;
      if (cleanText(asObject(outputs[key]).document_id)) continue;
      const config = asObject(rawItem.config);
      try {
        const created = await createDocumentInstance(orgId, cleanText(document.project_id), {
          document_type: cleanText(config.document_type) || "generic",
          ...(cleanText(config.template_id) ? { template_id: cleanText(config.template_id) } : {}),
          workflow_id: cleanText(config.workflow_id) || "",
          title: cleanText(config.title) || `${cleanText(rawItem.label) || "Generated document"} — ${cleanText(document.title) || "Document"}`,
          params: {
            ...(config.copy_params === false ? {} : asObject(document.params)),
            source_document_id: cleanText(document.id)
          },
          metadata: { generated_by: { document_id: cleanText(document.id), step_id: cleanText(step.id), item_kind: "generate_document" } }
        }, ctx);
        const generatedDoc = asObject(asObject(created).document);
        const ref = {
          document_id: cleanText(generatedDoc.id),
          document_type: cleanText(generatedDoc.document_type),
          title: cleanText(generatedDoc.title),
          generated_at: nowIso()
        };
        outputs[key] = ref;
        outputsChanged = true;
        generatedRefs.push({ ...ref, step_id: cleanText(step.id) });
      } catch (error) {
        await recordDocumentEvent(orgId, document, "document.workflow.generate_failed", {
          step_id: cleanText(step.id),
          message: error instanceof Error ? error.message : String(error)
        }, ctx, { emit: false }).catch(() => null);
      }
    }
  }

  // With platform.flows_documents on, the document's flow run moves to this state and is named in this save
  // (decision 19). The run is set to the state, never moved by a step, so a save that fails after it is put right by
  // the next one.
  const runId = await syncDocumentRun(orgId, document, rawDefinition, workflowState, ctx.userId);
  if (runId) workflowState.run_id = runId;
  const updated = await saveDocumentInstance(orgId, documentId, {
    ...document,
    ...(outputsChanged ? { outputs } : {}),
    workflow_state: workflowState,
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  }, { expectedRevision: expectedRevision || undefined });
  await recordDocumentEvent(orgId, updated, "document.workflow.updated", {
    current_step: currentStep,
    completed_steps: completed,
    ...(generatedRefs.length ? { generated_documents: generatedRefs } : {})
  }, ctx, { emit: false });
  return { document: updated, state: workflowState };
}

/**
 * Public (token) workflow view for the portal wizard: the CUSTOMER-audience
 * filtered definition + state. Documents without a workflow 404 so the portal
 * can fall back to the plain snapshot experience.
 */
export async function publicDocumentWorkflowDefinition(publicToken: string) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const document = await readDocumentInstance(found.orgId, cleanText(found.snapshot.document_id));
  const ref = asObject(document.workflow_ref);
  if (!cleanText(ref.workflow_id)) {
    throw notFound("document_workflow_not_found", "This document has no workflow attached.");
  }
  const definition = await workflowDefinitionForDocument(found.orgId, document);
  if (!definition) {
    throw notFound("document_workflow_not_found", "The document's workflow version was not found.");
  }
  const capabilityState = publicDocumentCapabilityState(await documentCapabilityState(found.orgId));
  const filtered = filterWorkflowByCapabilities(filterWorkflowForAudience(definition, "customer"), capabilityState);
  const sources = await workflowSourcesFor(found.orgId, document, filtered).catch(() => ({}));
  // The customer gets the navigation state only (never the run's id), and whether the stepper plays the workflow as a
  // flow (platform.flows_documents, flows phase 4); the portal has no organization flags of its own.
  const { run_id: _runId, ...publicState } = normalizedWorkflowState(document);
  const { isAppFlagEnabled } = await import("../platform/app_flags.js");
  return {
    orgId: found.orgId,
    document,
    workflow_ref: { workflow_id: cleanText(ref.workflow_id), version: Number(ref.version || 0) || null },
    definition: await workflowSaidWith(found.orgId, document, filtered, "customer").catch(() => filtered),
    state: publicState,
    flows_documents: await isAppFlagEnabled(found.orgId, "platform", "flows_documents").catch(() => false),
    contract: asObject(definition.contract),
    params: asObject(document.params),
    outputs: publicSignatureOutputs(asObject(document.outputs)),
    sources,
    capabilities: capabilityState.effectiveByKey
  };
}

/**
 * Public payment-intake config over a DOCUMENT token (the document twin of
 * the proposals public intake-config route). The portal's doc-widget checkout
 * only ever talks to the documents public API, so the org — and the customer
 * whose saved methods should surface — resolve from the document token. When
 * no provider is configured (or anything fails) this answers provider:null
 * and the portal keeps the legacy mock flow untouched.
 */
export async function publicDocumentPaymentIntakeConfig(publicToken: string) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const empty = { ready: false, message: "Online payments are not available right now.", provider: null as string | null, tokenization: null, surcharge: null, saved_methods: [] as JsonObject[], rails: { card: false, bank: false }, refund_policy: "" };
  try {
    const document = await readDocumentInstance(found.orgId, cleanText(found.snapshot.document_id));
    const entities = await documentScopeEntities(found.orgId, document, asObject(document.params))
      .catch(() => ({ project: {} as JsonObject, customer: {} as JsonObject, org: {} as JsonObject }));
    const customer = asObject(entities.customer);
    const contactRef = {
      ...(cleanText(customer.id) ? { id: cleanText(customer.id) } : {}),
      ...(cleanText(customer.email) ? { email: cleanText(customer.email).toLowerCase() } : {})
    };
    const { paymentIntakeConfig } = await import("../payments/intake.js");
    return await paymentIntakeConfig(found.orgId, contactRef, cleanText(document.branch_id || "default") || "default");
  } catch {
    return empty;
  }
}

/** Provider tokenization over a DOCUMENT token (mock providers tokenize server-side). */
export async function publicDocumentPaymentMethodIntent(publicToken: string, input: JsonObject) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const { requirePaymentsReady } = await import("../payments/readiness.js");
  const { provider } = await requirePaymentsReady(found.orgId, { rail: cleanText(input.type) === "bank" || cleanText(input.type) === "ach" ? "bank" : "card" });
  const { tokenizePaymentMethod } = await import("../payments/intake.js");
  return await tokenizePaymentMethod(found.orgId, provider, {
    type: cleanText(input.type),
    card: asObject(input.card),
    bank: asObject(input.bank),
    billing_details: asObject(input.billing_details)
  });
}

export async function publicDocumentWorkflow(publicToken: string) {
  const found = await findPublicDocumentSnapshot(publicToken);
  const document = await readDocumentInstance(found.orgId, cleanText(found.snapshot.document_id));
  const capabilityState = publicDocumentCapabilityState(await documentCapabilityState(found.orgId));
  const paymentSummary = documentCapabilityEnabled(capabilityState, DOCUMENT_CAPABILITIES.payments)
    ? await publicDocumentPaymentSummary(found.orgId, document).catch(() => null)
    : null;
  const signing = await signingStatus(found.orgId, cleanText(found.snapshot.id), publicToken);
  const obligations = cleanText(document.project_id)
    ? await listProjectObligations(found.orgId, cleanText(document.project_id), { skipFlag: true })
    : [];
  const defaults = await readDocumentDeliveryDefaults(found.orgId, cleanText(document.branch_id) || "default");
  const company = asObject(await readOrganization(found.orgId));
  const completionMessage = String(found.snapshot.customer_completion_message ?? defaults.completion_message)
    .replace(/\{\{\s*company\s*\}\}/gi, cleanText(company.name || company.company_name || asObject(company.data).name) || "Company");
  return {
    orgId: found.orgId,
    snapshot: {
      ...found.snapshot,
      resolved_definition: filterDocumentDefinitionByCapabilities(asObject(found.snapshot.resolved_definition), capabilityState),
      output_defs: filterOutputDefinitionsByCapabilities(asObject(found.snapshot.output_defs), capabilityState)
    } as JsonObject,
    document,
    capabilities: capabilityState.effectiveByKey,
    signing,
    workflow: {
      customer_complete: documentCustomerComplete(document, found.snapshot, signing, obligations),
      completion_message: completionMessage,
      ...(paymentSummary ? { payment_summary: paymentSummary } : {})
    }
  };
}

export { listProjectDocuments, readDocumentInstance };

/** Department classification never grants access to the parent project or bypasses document lifecycle gates. */
export function requireDocumentDepartmentAccess(ctx: PlatformAuthContext, resource: JsonObject, permission = "") {
  if (ctx.userId === "system_automation") return;
  if (!canAccessDepartmentResource(ctx, resource, permission || "view_projects|view_documents") || !hasResourcePermission(ctx, permission, resource)) throw forbidden("document_department_denied", "This document is outside your department access.");
}
