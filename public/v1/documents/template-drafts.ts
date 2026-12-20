// A document template being edited (docs/architecture/document-templates.md): its published versions are immutable
// (documents/storage.ts), and the edit in progress is the template's one draft, kept on the template record (`draft`)
// until it is published or discarded. Everything that edits a template goes through here: the template widgets (the
// document and its panel, wherever they are open), the Template Studio's template workspace and the assistant's
// document_template_* editing tools. Each save tells every open page (realtime topic `documents.template.<id>`), so
// an open editor follows a change made anywhere, by a person or by the assistant. New documents start from the
// published version; a draft changes nothing until it is published.

import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { DOCUMENT_CAPABILITIES, documentCapabilityState, requireDocumentTypeEnabled } from "./capability_policy.js";
import { ensureDefaultDocumentAssets } from "./library-copies.js";
import { chosenThemeRef, defaultThemeId } from "./template-theme.js";
import { FMDocModel } from "./schemas.js";
import { listDocumentTemplates, patchDocumentTemplate, publishDocumentTemplate, readDocumentTemplate, readDocumentTemplateVersion } from "./storage.js";

export const TEMPLATE_EDIT_PERMISSION = "manage_company_settings";
export const templateTopic = (templateId: string) => `documents.template.${templateId}`;

export async function requireTemplateEditing(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, TEMPLATE_EDIT_PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required to change document templates.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.studio);
}

export type TemplateForEditing = {
  template: JsonObject;
  /** What is being edited: the draft, else the published version; {} when the template has neither yet. */
  definition: JsonObject;
  has_draft: boolean;
  /** A version was published after this draft was started: publishing the draft replaces it. */
  draft_behind: boolean;
  /** The theme its documents get while none is chosen for it (definition.theme_ref null): the organization's default now. */
  default_theme_id: string;
  revision: number;
};

/** A template row without its draft's definition, which is as large as the template itself. */
export function templateRow(template: JsonObject): JsonObject {
  const { draft, ...row } = template;
  return { ...row, has_draft: Object.keys(asObject(asObject(draft).definition)).length > 0 };
}

/** A template as an editor sees it: the draft when there is one, else the published definition. */
export async function readTemplateForEditing(orgId: string, templateId: string): Promise<TemplateForEditing> {
  await ensureDefaultDocumentAssets(orgId);
  const template = await readDocumentTemplate(orgId, cleanText(templateId));
  const current = Number(template.current_version || 0);
  const draft = asObject(template.draft), drafted = asObject(draft.definition);
  const hasDraft = Object.keys(drafted).length > 0;
  const version = !hasDraft && current ? await readDocumentTemplateVersion(orgId, cleanText(template.id), current) : null;
  const published = version ? asObject(asObject(version).definition) : {};
  return {
    template: templateRow(template),
    // An untouched library template follows the organization's default, and so does what is made of it from here.
    definition: hasDraft ? drafted : version ? { ...published, theme_ref: chosenThemeRef(template, published) } : {},
    default_theme_id: await defaultThemeId(orgId, cleanText(template.document_type) || "generic"),
    has_draft: hasDraft,
    draft_behind: hasDraft && Number(draft.base_version || 0) < current,
    revision: Number(template.revision || 0)
  };
}

/** Finds a template by id or by name (case and spacing ignored), among the organization's that are not archived. */
export async function findTemplates(orgId: string, idOrName: string) {
  const plain = (value: unknown) => cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const wanted = cleanText(idOrName);
  if (!wanted) return [];
  await ensureDefaultDocumentAssets(orgId);
  const templates = (await listDocumentTemplates(orgId)).filter((template) => cleanText(template.status) !== "archived");
  const exact = templates.filter((template) => cleanText(template.id) === wanted);
  if (exact.length) return exact;
  const named = templates.filter((template) => plain(template.name) === plain(wanted));
  if (named.length) return named;
  // "the roof proposal template" finds "Roof Proposal": every word asked for is in the name.
  const words = plain(wanted).split(" ").filter((word) => word && !["the", "our", "my", "a", "template", "templates"].includes(word));
  return words.length ? templates.filter((template) => words.every((word) => plain(template.name).includes(word))) : [];
}

function announce(ctx: PlatformAuthContext, templateId: string, change: "draft" | "published" | "discarded", revision: number) {
  void publishRealtimeEvent({ organization_id: ctx.orgId, topic: templateTopic(templateId), payload: { template_id: templateId, change, revision, by_user_id: ctx.userId } }).catch(() => null);
  // Its thumbnails are drawn again (thumbnails.ts reaches this file through the assistant's tools, so it is loaded here on use).
  void import("./thumbnails.js").then(({ scheduleThumbnail }) => scheduleThumbnail(ctx.orgId, "template", templateId)).catch(() => null);
}

/** What stops a definition from being saved: the document model's own rules. */
export function templateDefinitionProblems(definition: JsonObject): string[] {
  const result = FMDocModel.validateDocument(definition);
  return result.ok ? [] : result.errors.slice(0, 8).map((entry) => `${entry.path}: ${entry.message}`);
}

/** Saves the template's draft. Refused when the definition is not a valid document, or with a stale expected_revision. */
export async function saveTemplateDraft(ctx: PlatformAuthContext, templateId: string, definition: JsonObject, options: { expected_revision?: number; department_ids?: unknown; department_access?: unknown } = {}) {
  await requireTemplateEditing(ctx);
  const errors = templateDefinitionProblems(definition);
  if (errors.length) throw badRequest("document_template_invalid", `The template is not valid: ${errors.join("; ")}`, { errors });
  const template = await readDocumentTemplate(ctx.orgId, templateId);
  const previous = asObject(template.draft);
  const base = Object.keys(asObject(previous.definition)).length ? Number(previous.base_version || 0) : Number(template.current_version || 0);
  const saved = await patchDocumentTemplate(ctx.orgId, cleanText(template.id), {
    draft: { definition, saved_at: new Date().toISOString(), saved_by_user_id: ctx.userId, base_version: base },
    ...(Array.isArray(options.department_ids) ? { department_ids: options.department_ids } : {}),
    ...(options.department_access ? { department_access: options.department_access } : {}),
    ...(options.expected_revision ? { expected_revision: options.expected_revision } : {})
  }, ctx);
  announce(ctx, cleanText(template.id), "draft", Number(saved.revision || 0));
  return await readTemplateForEditing(ctx.orgId, cleanText(template.id));
}

export async function discardTemplateDraft(ctx: PlatformAuthContext, templateId: string) {
  await requireTemplateEditing(ctx);
  const saved = await patchDocumentTemplate(ctx.orgId, templateId, { draft: null }, ctx);
  announce(ctx, templateId, "discarded", Number(saved.revision || 0));
  return await readTemplateForEditing(ctx.orgId, templateId);
}

/** Publishes the draft as the template's next version; documents made from the template start from it. */
export async function publishTemplateDraft(ctx: PlatformAuthContext, templateId: string) {
  await requireTemplateEditing(ctx);
  const editing = await readTemplateForEditing(ctx.orgId, templateId);
  if (!editing.has_draft) return editing;
  requireDocumentTypeEnabled(await documentCapabilityState(ctx.orgId), editing.template.document_type);
  const errors = templateDefinitionProblems(editing.definition);
  if (errors.length) throw badRequest("document_template_invalid", `The template is not valid: ${errors.join("; ")}`, { errors });
  // A marketing design's every look is drawn and checked before it is published (marketing/quality.ts).
  if (cleanText(editing.template.document_type) === "marketing") await (await import("./marketing/quality.js")).requireGoodLooks(ctx.orgId, editing.definition);
  const template = await publishDocumentTemplate(ctx.orgId, templateId, { definition: editing.definition, expected_version: Number(editing.template.current_version || 0) }, ctx);
  announce(ctx, templateId, "published", Number(template.revision || 0));
  return await readTemplateForEditing(ctx.orgId, templateId);
}

/** The template was published another way (the publish route): open editors follow it. */
export function announceTemplatePublished(ctx: PlatformAuthContext, templateId: string, revision: number) { announce(ctx, templateId, "published", revision); }
