// A presentation being edited (docs/architecture/presentation-modules.md, "Editing"): its published versions are
// immutable, and the edit in progress is the module's one draft, kept on the module record (`draft`) until it is
// published or discarded, as a document template's is (documents/template-drafts.ts). The presentation editor and the
// assistant's presentation_* tools both go through here; each save tells every open editor (realtime topic
// `documents.presentation.<module id>`). New proposals start from the published version; a draft changes nothing.

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../platform/errors.js";
import { publishRealtimeEvent } from "../../platform/realtime.js";
import { contentHash, jsonClone } from "../../platform/publication/validation.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { FMDocModel } from "../schemas.js";
import { dropLostTaps, slidesOf } from "./presentation-pages.js";
import { validateModuleDefinition } from "./schemas.js";
import { lockedSlidesChanged, slideFieldProblems } from "./presentation-visibility.js";
import { storeModuleVersion } from "./service.js";
import { getRecord, MODULES, saveRecord, VERSIONS } from "./storage.js";

export const PRESENTATION_EDIT_PERMISSION = "manage_company_settings";
export const presentationTopic = (moduleId: string) => `documents.presentation.${moduleId}`;

export type PresentationForEditing = {
  id: string; name: string;
  /** What is being edited: the draft's slides, else the published version's. */
  layout: JsonObject;
  has_draft: boolean;
  /** Something newer was published after this draft was started: publishing the draft replaces it. */
  draft_behind: boolean;
  version: string; revision: number;
};

export async function requirePresentationEditor(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, PRESENTATION_EDIT_PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required to change presentations.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.studio);
}

/** The module, its published definition and its draft. Archived ones too: they are opened to be taken back. */
export async function loadPresentation(orgId: string, moduleId: string) {
  const module = moduleId ? await getRecord(orgId, MODULES, moduleId).catch((error) => { if (Number(asObject(error).statusCode) === 404) return null; throw error; }) : null;
  if (!module || module.kind !== "presentation") throw notFound("presentation_not_found", "That presentation was not found.");
  const published = asObject((await getRecord(orgId, VERSIONS, `${moduleId}_${cleanText(module.version)}`)).definition);
  // Before the draft: the module's slides must be pages. A fluid view is a page of a website, not a deck.
  if (!slidesOf(published.renderer).length) throw badRequest("presentation_not_slides", "This presentation is not made of slides.");
  return { module, published, draft: asObject(module.draft) };
}

export async function readPresentationForEditing(orgId: string, moduleId: string): Promise<PresentationForEditing> {
  const { module, published, draft } = await loadPresentation(orgId, cleanText(moduleId)), drafted = asObject(draft.layout), has_draft = asArray(drafted.pages).length > 0;
  return {
    id: cleanText(module.id), name: (has_draft && cleanText(draft.name)) || cleanText(published.name), layout: has_draft ? drafted : asObject(published.renderer),
    has_draft, draft_behind: has_draft && cleanText(draft.base_version) !== cleanText(module.version), version: cleanText(module.version), revision: Number(module.revision || 0)
  };
}

/** Whoever may change presentations, about one of this organization's. */
export async function requirePresentationEditing(ctx: PlatformAuthContext, moduleId: string) {
  await requirePresentationEditor(ctx);
  return readPresentationForEditing(ctx.orgId, moduleId);
}

/** Tells the open editors, and has the pictures in Templates' list catch up (documents/thumbnails.ts). */
export function announcePresentation(ctx: PlatformAuthContext, moduleId: string, change: "draft" | "published" | "discarded", revision: number) {
  void import("../thumbnails.js").then(({ scheduleThumbnail }) => scheduleThumbnail(ctx.orgId, "presentation", moduleId)).catch(() => null);
  void publishRealtimeEvent({ organization_id: ctx.orgId, topic: presentationTopic(moduleId), payload: { presentation_id: moduleId, change, revision, by_user_id: ctx.userId } }).catch(() => null);
}

/** Steps that animate an element no longer on their slide are dropped with it, taps to a page that is gone, and widgets nobody holds a piece of. */
export function tidySlides(layout: JsonObject) {
  dropLostTaps(layout);
  for (const page of asArray(layout.pages).map(asObject)) {
    if (!asArray(page.steps).length) continue;
    const here = new Set<string>();
    FMDocModel.walkNodes({ ...layout, pages: [page] }, (node: JsonObject) => { here.add(cleanText(node.id)); });
    page.steps = asArray(page.steps).map(asObject).map((step) => ({ ...step, actions: asArray(step.actions).map(asObject).filter((action) => here.has(cleanText(action.node))) })).filter((step) => step.actions.length);
  }
  (FMDocModel as unknown as { pruneAssemblies(doc: JsonObject): JsonObject }).pruneAssemblies(layout);
  return layout;
}

/** What a new version leaves on the record: whether it is archived. */
export const keptOf = (module: JsonObject): JsonObject => cleanText(module.status) ? { status: cleanText(module.status) } : {};

/** The whole definition with these slides and this name, checked as publishing checks it. */
export const definitionWith = (published: JsonObject, layout: JsonObject, name: string) => validateModuleDefinition({ ...published, name: name || cleanText(published.name), renderer: layout });

/** Saves the draft. Refused when it could not be published, or with a stale expected_revision. */
export async function savePresentationDraft(ctx: PlatformAuthContext, moduleId: string, change: { layout?: JsonObject; name?: string; expected_revision?: number }) {
  await requirePresentationEditor(ctx);
  const { module, published, draft } = await loadPresentation(ctx.orgId, moduleId), revision = Number(module.revision || 0);
  if (change.expected_revision && change.expected_revision !== revision) throw conflict("presentation_changed", "This presentation was changed somewhere else.", { revision });
  const started = asArray(asObject(draft.layout).pages).length > 0;
  const layout = change.layout ? jsonClone(change.layout) : started ? asObject(draft.layout) : asObject(published.renderer);
  const name = cleanText(change.name).slice(0, 200) || (started && cleanText(draft.name)) || cleanText(published.name);
  if (!slidesOf(layout).length) throw badRequest("presentation_needs_slide", "A presentation needs at least one slide.");
  const problems = slideFieldProblems(layout);
  if (problems.length) throw badRequest("presentation_slide_invalid", problems[0]!, { problems });
  const locked = change.layout ? lockedSlidesChanged(started ? asObject(draft.layout) : asObject(published.renderer), layout) : [];
  if (locked.length) throw forbidden("presentation_slide_locked", `${locked[0]} is locked. Unlock it first.`, { slides: locked });
  definitionWith(published, layout, name);
  const { id: _id, revision: _revision, ...record } = module;
  const saved = await saveRecord(ctx.orgId, MODULES, moduleId, { ...record, draft: { layout, name, base_version: started ? cleanText(draft.base_version) : cleanText(module.version), saved_at: new Date().toISOString(), saved_by_user_id: ctx.userId } }, revision || undefined);
  announcePresentation(ctx, moduleId, "draft", Number(saved.revision || 0));
  return readPresentationForEditing(ctx.orgId, moduleId);
}

export async function discardPresentationDraft(ctx: PlatformAuthContext, moduleId: string) {
  await requirePresentationEditor(ctx);
  const { module } = await loadPresentation(ctx.orgId, moduleId);
  if (!module.draft) return readPresentationForEditing(ctx.orgId, moduleId);
  const { id: _id, revision, draft: _draft, ...record } = module;
  const saved = await saveRecord(ctx.orgId, MODULES, moduleId, record, Number(revision) || undefined);
  announcePresentation(ctx, moduleId, "discarded", Number(saved.revision || 0));
  return readPresentationForEditing(ctx.orgId, moduleId);
}

/** Publishes the draft: proposals presented from now on use it. The new version's record holds no draft. */
export async function publishPresentationDraft(ctx: PlatformAuthContext, moduleId: string, options: { expected_revision?: number } = {}) {
  await requirePresentationEditor(ctx);
  const { module, published } = await loadPresentation(ctx.orgId, moduleId), editing = await readPresentationForEditing(ctx.orgId, moduleId);
  if (options.expected_revision && options.expected_revision !== Number(module.revision || 0)) throw conflict("presentation_changed", "This presentation was changed somewhere else.", { revision: Number(module.revision || 0) });
  if (!editing.has_draft) return editing;
  const definition = definitionWith(published, tidySlides(jsonClone(editing.layout)), editing.name);
  // Edited back to what is published: there is nothing new to publish.
  if (contentHash(definition) === cleanText(module.version)) return discardPresentationDraft(ctx, moduleId);
  const stored = await storeModuleVersion(ctx.orgId, definition, moduleId, { keep: keptOf(module) });
  announcePresentation(ctx, moduleId, "published", Number(stored.revision || 0));
  return readPresentationForEditing(ctx.orgId, moduleId);
}
