// A document that leaves its organization (docs/architecture/document-themes.md, "Copying a document out").
//
// Inside an organization a document refers to its template, workflow, theme and branding by version. Those
// references mean nothing anywhere else, so a copy that leaves carries them whole: `exportDocumentBundle` makes one
// self-contained, checksummed value (pictures inlined), and `importDocumentBundle` makes a new draft from it in
// another organization, with its own copies of the versions it needs and pins to those. Anything that moves a document
// to another organization or into a file goes through here. (A whole organization's clone, platform/org-copy, copies
// every version row instead.)
//
// What stays behind: the project, contacts, outputs, signatures, snapshots and delivery. A signed document's evidence
// is its sealed PDF, never a copy of the record.

import { badRequest } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readMediaFile, type JsonObject } from "../platform/storage.js";
import { createDocumentInstance, patchDocumentInstance, requireDocumentDepartmentAccess, templateDefinitionFor } from "./service.js";
import {
  createDocumentTemplate, createDocumentTheme, createDocumentWorkflow, readDocumentInstance, readDocumentTemplate, readDocumentTemplateVersion,
  readDocumentTheme, readDocumentThemeVersion, readDocumentWorkflow, readDocumentWorkflowVersion
} from "./storage.js";
import { canonicalJson, currentBrandingRecord, documentStylePins, readBrandingVersion, sha256, storeBrandingVersion } from "./style-pins.js";

export const DOCUMENT_BUNDLE_FORMAT = "firstmate.document";
export const DOCUMENT_BUNDLE_VERSION = 1;
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

function obj(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** A copy of `value` whose media references hold the picture itself (a data URI) instead of an id. */
export async function inlineMedia(orgId: string, value: unknown, missing: Set<string>): Promise<unknown> {
  if (Array.isArray(value)) return await Promise.all(value.map((item) => inlineMedia(orgId, item, missing)));
  if (!value || typeof value !== "object") return value;
  const source = value as JsonObject;
  const mediaId = text(source.media_id) || text(source.mediaId);
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(source)) {
    if (mediaId && (key === "media_id" || key === "mediaId" || key === "url")) continue;
    out[key] = await inlineMedia(orgId, item, missing);
  }
  if (mediaId) {
    const file = await readMediaFile(orgId, mediaId, text(source.variant) || "original").catch(() => null);
    if (!file?.bytes.length || file.bytes.length > MAX_PICTURE_BYTES || !text(file.contentType).startsWith("image/")) missing.add(mediaId);
    else out.url = `data:${file.contentType};base64,${file.bytes.toString("base64")}`;
  }
  return out;
}

type Part = { source_id?: string; name: string; document_type?: string; metadata?: JsonObject; definition: JsonObject };
export type DocumentBundle = {
  format: string; version: number; document: JsonObject;
  template: Part | null; workflow: Part | null; theme: Part | null;
  branding: { branch_id: string; branding: JsonObject; logo_url: string };
  checksum: string;
};

function bundleChecksum(bundle: JsonObject) {
  const { checksum: _checksum, ...content } = bundle;
  return sha256(canonicalJson(content));
}

/** The document with everything it refers to, at the versions it is drawn with. Refused rather than made incomplete. */
export async function exportDocumentBundle(orgId: string, documentId: string, ctx: PlatformAuthContext): Promise<DocumentBundle> {
  const document = await readDocumentInstance(orgId, documentId);
  requireDocumentDepartmentAccess(ctx, document);
  if (text(document.source) === "uploaded") throw badRequest("document_bundle_upload", "An uploaded file is copied as the file itself.");
  if (text(obj(document.module_ref).execution_id)) throw badRequest("document_bundle_module", "A document made by custom behavior cannot be copied to another organization.");
  const pins = await documentStylePins(orgId, document);
  const themeRef = obj(pins.theme_ref), templateId = text(obj(document.template_ref).template_id), workflowRef = obj(document.workflow_ref);
  const missing = new Set<string>();
  const inline = async (value: unknown) => obj(await inlineMedia(orgId, value, missing));

  let template: Part | null = null;
  if (templateId) {
    const record = await readDocumentTemplate(orgId, templateId);
    const definition = await templateDefinitionFor(orgId, document);
    if (obj(definition.program).enabled === true) throw badRequest("document_bundle_module", "A document whose template has custom behavior cannot be copied to another organization.");
    template = { source_id: templateId, name: text(record.name), document_type: text(record.document_type), metadata: { customer_presentation: obj(obj(record.metadata).customer_presentation) }, definition: await inline(definition) };
  }
  let workflow: Part | null = null;
  if (text(workflowRef.workflow_id)) {
    const record = await readDocumentWorkflow(orgId, text(workflowRef.workflow_id));
    const version = await readDocumentWorkflowVersion(orgId, text(workflowRef.workflow_id), Number(workflowRef.version || 0) || undefined);
    if (!version) throw badRequest("document_bundle_incomplete", "The document's workflow version could not be read.");
    if (obj(obj(version.definition).program).enabled === true) throw badRequest("document_bundle_module", "A document whose workflow has custom behavior cannot be copied to another organization.");
    workflow = { name: text(record.name), definition: await inline(version.definition) };
  }
  let theme: Part | null = null;
  if (text(themeRef.theme_id)) {
    const record = await readDocumentTheme(orgId, text(themeRef.theme_id));
    const version = await readDocumentThemeVersion(orgId, text(themeRef.theme_id), Number(themeRef.version || 0) || undefined);
    if (!version) throw badRequest("document_bundle_incomplete", "The document's theme version could not be read.");
    theme = { name: text(record.name), definition: await inline(version.definition) };
  }
  const pinned = await readBrandingVersion(orgId, pins.branding_ref) || await currentBrandingRecord(orgId, text(document.branch_id));
  const content = {
    format: DOCUMENT_BUNDLE_FORMAT, version: DOCUMENT_BUNDLE_VERSION,
    document: {
      document_type: text(document.document_type), title: text(document.title),
      params: await inline(document.params), overrides: await inlineMedia(orgId, Array.isArray(document.overrides) ? document.overrides : [], missing),
      theme_overrides: obj(document.theme_overrides),
      tags: Array.isArray(document.tags) ? document.tags : [], customer_presentation: obj(obj(document.metadata).customer_presentation)
    },
    template, workflow, theme,
    branding: { branch_id: "default", branding: pinned.branding, logo_url: pinned.logo_url }
  };
  if (missing.size) throw badRequest("document_bundle_media", "Some of the document's pictures could not be read, so a copy would be incomplete.", { media_ids: [...missing] });
  // As it will be read back from a file: no undefined values.
  const plain = JSON.parse(JSON.stringify(content)) as JsonObject;
  return { ...plain, checksum: bundleChecksum(plain) } as DocumentBundle;
}

/** `value` with every string that is exactly `from` (an id a workflow step names) replaced. */
function renamed(value: unknown, from: string, to: string): unknown {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((item) => renamed(item, from, to));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as JsonObject).map(([key, item]) => [key, renamed(item, from, to)]));
}

/** This organization's copy of a bundled template, workflow or theme: made once per content, then used again. */
async function localCopy(
  orgId: string, prefix: string, part: Part, ctx: PlatformAuthContext,
  read: (orgId: string, id: string) => Promise<JsonObject>, create: typeof createDocumentTheme, readVersion: typeof readDocumentThemeVersion
) {
  const id = `${prefix}_copy_${sha256(canonicalJson(part)).slice(0, 24)}`;
  const existing = await read(orgId, id).catch(() => null);
  if (!existing) await create(orgId, { id, name: part.name, status: "active", ...(part.document_type ? { document_type: part.document_type } : {}), metadata: { ...obj(part.metadata), copied_in: true }, definition: part.definition }, ctx);
  // The version that is the bundle's: the copy may have been edited here since, or archived.
  const first = await readVersion(orgId, id, 1);
  if (!first) throw badRequest("document_bundle_incomplete", "The copied document's design could not be saved.");
  return { id, version: 1 };
}

/** A new draft in `orgId` from a bundle, drawn exactly as the original was. */
export async function importDocumentBundle(orgId: string, input: unknown, ctx: PlatformAuthContext, options: { projectId?: string } = {}) {
  const bundle = obj(input);
  if (bundle.format !== DOCUMENT_BUNDLE_FORMAT || bundle.version !== DOCUMENT_BUNDLE_VERSION) throw badRequest("document_bundle_format", "This is not a document copy this version can read.");
  if (bundleChecksum(bundle) !== bundle.checksum) throw badRequest("document_bundle_checksum", "The document copy does not match its checksum.");
  const { document: source, template, workflow, theme, branding } = bundle as unknown as DocumentBundle;
  const themeCopy = theme ? await localCopy(orgId, "docthm", theme, ctx, readDocumentTheme, createDocumentTheme, readDocumentThemeVersion) : null;
  const templateCopy = template ? await localCopy(orgId, "doctpl", template, ctx, readDocumentTemplate, createDocumentTemplate, readDocumentTemplateVersion) : null;
  // The workflow's steps name the template by its id: the copy's here.
  const localWorkflow = workflow && template?.source_id && templateCopy ? { ...workflow, definition: obj(renamed(workflow.definition, template.source_id, templateCopy.id)) } : workflow;
  const workflowCopy = localWorkflow ? await localCopy(orgId, "docwfl", localWorkflow, ctx, readDocumentWorkflow, createDocumentWorkflow, readDocumentWorkflowVersion) : null;
  const brandingRef = await storeBrandingVersion(orgId, branding);
  const { document } = await createDocumentInstance(orgId, options.projectId || "", {
    document_type: source.document_type, title: source.title, params: obj(source.params), tags: source.tags,
    template_id: templateCopy?.id ?? null, ...(templateCopy ? { template_version: templateCopy.version } : {}),
    workflow_id: workflowCopy?.id ?? null,
    ...(themeCopy ? { theme_ref: { theme_id: themeCopy.id, version: themeCopy.version } } : {}),
    branding_ref: brandingRef, theme_overrides: obj(source.theme_overrides),
    metadata: { customer_presentation: obj(source.customer_presentation) }
  }, ctx);
  const overrides = Array.isArray(source.overrides) ? source.overrides : [];
  return overrides.length ? await patchDocumentInstance(orgId, String(document.id), { overrides }, ctx) : document;
}
