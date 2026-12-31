// Templates' Presentations tab (docs/architecture/presentation-modules.md, "The Presentations tab"): the organization's
// presentations as cards, what New starts from, and what a card's menu does. What is on the slides is changed in the
// editor (presentation-editing.ts). The tab's routes, the published studio.records.* actions and the assistant's
// studio_record tools all come through here.

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { badRequest, notFound } from "../../platform/errors.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { userPublicationContext } from "../../platform/publication/context.js";
import { contentHash, jsonClone } from "../../platform/publication/validation.js";
import { libraryEntries, libraryEntry } from "../../config-library/library.js";
import { PRESENTATION_DECK_KIND } from "../../config-library/kinds/document-shared.js";
import type { PresentationDeckEntry } from "../../config-library/kinds/presentation-deck.js";
import { FMDocModel } from "../schemas.js";
import { listDocumentTemplates, listDocumentWorkflows, readDocumentWorkflowVersion } from "../storage.js";
import { libraryDeckItem, mayEditThumbnail, withThumbnails, type Thumbnail } from "../thumbnails.js";
import { announcePresentation, definitionWith, keptOf, loadPresentation, requirePresentationEditor, tidySlides } from "./presentation-editing.js";
import { slidesOf } from "./presentation-pages.js";
import { deckDefinition, namedPresentation, presentationModuleRecords, scopePresentationDefinition, type PresentationDeckPreset } from "./presentation-service.js";
import { storeModuleVersion } from "./service.js";
import { getRecord, moduleRow, MODULES, saveRecord, VERSIONS } from "./storage.js";

/** Slides are counted; a pop-up is not one of them. */
const pagesOf = slidesOf;

/** A fact about a published version, which never changes: read once in a process, not with every list. */
const facts = new Map<string, unknown>();
async function factOf<T>(key: string, read: () => Promise<T>): Promise<T> {
  if (facts.has(key)) return facts.get(key) as T;
  const value = await read();
  if (facts.size > 5000) facts.clear();
  facts.set(key, value);
  return value;
}
const publishedSlides = (orgId: string, module: JsonObject) => {
  const id = `${cleanText(module.id)}_${cleanText(module.version)}`;
  return factOf(`${orgId}:slides:${id}`, async () => pagesOf(asObject((await getRecord(orgId, VERSIONS, id)).definition).renderer).length);
};

/** The proposals (document templates) that show each presentation, by its id: named as a new draft finds it (`namedPresentation`). */
async function proposalsUsing(orgId: string) {
  const [templates, workflows] = await Promise.all([listDocumentTemplates(orgId), listDocumentWorkflows(orgId)]);
  const current = new Map(workflows.map((row) => [cleanText(row.id), Number(row.current_version || 0)]));
  const using = new Map<string, Array<{ id: string; name: string }>>();
  for (const template of templates) {
    const metadata = asObject(template.metadata), workflowId = cleanText(metadata.default_workflow_id), version = current.get(workflowId) || 0;
    const completion = version ? await factOf(`${orgId}:completion:${workflowId}:${version}`, async () => asObject(asObject(await readDocumentWorkflowVersion(orgId, workflowId, version).catch(() => null)).definition).completion ?? null) : null;
    const shown = cleanText(namedPresentation({ completion }, metadata).module_id);
    if (shown) using.set(shown, [...(using.get(shown) || []), { id: cleanText(template.id), name: cleanText(template.name) }]);
  }
  return using;
}

/** The tab's cards: the organization's presentations made of slides, with their first slide's picture; for whoever may
 *  edit them, also what each looks like unpublished and which proposals show it. */
export async function presentationCards(ctx: PlatformAuthContext, options: { archived?: boolean } = {}): Promise<JsonObject[]> {
  await (await import("../library-copies.js")).ensureDefaultDocumentAssets(ctx.orgId, ctx);
  const records = await presentationModuleRecords(userPublicationContext(ctx, { executionKind: "module" }), options), edits = await mayEditThumbnail(ctx, "presentation");
  const slides = new Map(await Promise.all(records.map(async (module) => [cleanText(module.id), (edits && pagesOf(asObject(module.draft).layout).length) || await publishedSlides(ctx.orgId, module).catch(() => 0)] as const)));
  // A fluid page is not a deck: the editor does not open it (`presentation_not_slides`).
  const decks = records.filter((module) => slides.get(cleanText(module.id))).sort((a, b) => cleanText(a.name).localeCompare(cleanText(b.name), undefined, { numeric: true }));
  const [pictured, using] = await Promise.all([withThumbnails(ctx.orgId, "presentation", decks, { drafts: edits }), edits ? proposalsUsing(ctx.orgId) : null]);
  // New is one press away: what it can start from is drawn in the company's colors while the list is looked at.
  if (edits) void presentationDecks(ctx).catch(() => null);
  return pictured.map((module) => ({
    ...moduleRow(module), ...(edits && cleanText(asObject(module.draft).name) ? { name: cleanText(asObject(module.draft).name) } : {}),
    status: module.status === "archived" ? "archived" : "active", slides: slides.get(cleanText(module.id)) || 0, ...(using ? { used_by: using.get(cleanText(module.id)) || [] } : {})
  }));
}

/** What New can start from: FirstMate's decks, each with its first slide in the company's colors. */
export async function presentationDecks(ctx: PlatformAuthContext): Promise<Array<{ id: string; deck_id: string; name: string; slides: number; thumbnail: Thumbnail | null }>> {
  await requirePresentationEditor(ctx);
  const decks = libraryEntries<PresentationDeckEntry>(PRESENTATION_DECK_KIND).filter((entry) => pagesOf(entry.data.layout).length).map((entry) => ({
    id: libraryDeckItem(entry.id), deck_id: entry.id, name: entry.data.name, slides: pagesOf(entry.data.layout).length, version: entry.sha256
  }));
  return (await withThumbnails(ctx.orgId, "presentation", decks)).map(({ version: _version, ...deck }) => deck);
}

/** One white slide of the size every deck has: the editor's own blank one (firstmate-presentation-editor.js blankDocument). */
function blankSlides() {
  const layout = FMDocModel.createDocument({ kind: "document" });
  layout.settings = { ...asObject(layout.settings), paper: { size: "slide" } };
  layout.metadata = { ...asObject(layout.metadata), presentation: { version: 1 } };
  layout.assemblies = {};
  const paper = FMDocModel.paperDimensions(layout);
  layout.pages = [FMDocModel.createPage("custom", { name: "Slide 1", children: [FMDocModel.createNode("shape", {
    name: "Background", frame: { x: 0, y: 0, w: paper.w_pt, h: paper.h_pt, layout: "absolute", z: 0 }, style: { fill: { type: "solid", color: "#ffffff" } }, props: { shape: "rect", corner_radius: 0 }, locks: { move: true, rotate: true }
  })] })];
  return layout;
}

/** The name, or the first "name 2", "name 3" no other presentation of the organization has. */
async function freeName(ctx: PlatformAuthContext, name: string) {
  const context = userPublicationContext(ctx, { executionKind: "module" });
  const taken = new Set((await presentationModuleRecords(context)).flatMap((module) => [cleanText(module.name), cleanText(asObject(module.draft).name)]).map((value) => value.toLowerCase()));
  for (let number = 1; ; number += 1) { const free = number === 1 ? name : `${name} ${number}`; if (!taken.has(free.toLowerCase())) return free; }
}
async function made(ctx: PlatformAuthContext, definition: unknown) {
  const stored = await storeModuleVersion(ctx.orgId, definition);
  announcePresentation(ctx, cleanText(stored.id), "published", Number(stored.revision || 0));
  return moduleRow(stored);
}

/** A new presentation of the organization's own: from one of FirstMate's decks, else one blank slide. */
export async function createOrganizationPresentation(ctx: PlatformAuthContext, input: { deck_id?: string; name?: string }) {
  await requirePresentationEditor(ctx);
  const wanted = cleanText(input.deck_id), deck = wanted ? libraryEntry<PresentationDeckEntry>(PRESENTATION_DECK_KIND, wanted) : null;
  if (wanted && !deck) throw notFound("presentation_deck_not_found", "That presentation was not found.");
  const name = await freeName(ctx, cleanText(input.name).slice(0, 200) || deck?.data.name || "New presentation");
  return made(ctx, deck ? deckDefinition(deck.data as unknown as PresentationDeckPreset["data"], name) : scopePresentationDefinition({ name, layout: blankSlides() }));
}

/** A copy of what the editor shows: unpublished changes included. */
export async function duplicatePresentation(ctx: PlatformAuthContext, moduleId: string, input: { name?: string } = {}) {
  await requirePresentationEditor(ctx);
  const { published, draft } = await loadPresentation(ctx.orgId, moduleId), drafted = pagesOf(draft.layout).length > 0;
  const name = cleanText(input.name).slice(0, 200) || `${(drafted && cleanText(draft.name)) || cleanText(published.name) || "Untitled"} (copy)`.slice(0, 200);
  return made(ctx, definitionWith(published, tidySlides(jsonClone(drafted ? asObject(draft.layout) : asObject(published.renderer))), name));
}

/** Named at once, in the published version and in the changes somebody has started, which stay unpublished. */
export async function renamePresentation(ctx: PlatformAuthContext, moduleId: string, value: string) {
  await requirePresentationEditor(ctx);
  const name = cleanText(value).slice(0, 200);
  if (!name) throw badRequest("presentation_name", "A presentation needs a name.");
  const { module, published, draft } = await loadPresentation(ctx.orgId, moduleId), definition = definitionWith(published, asObject(published.renderer), name), drafted = pagesOf(draft.layout).length > 0;
  if (cleanText(published.name) === name && (!drafted || cleanText(draft.name) === name)) return moduleRow(module);
  // The slides under a draft are the ones it was started from, whatever they are called. One that only held a name is done.
  const stays = drafted && contentHash(definitionWith(published, asObject(draft.layout), name)) !== contentHash(definition) ? { draft: { ...draft, name, ...(cleanText(draft.base_version) === cleanText(module.version) ? { base_version: contentHash(definition) } : {}) } } : {};
  const stored = await storeModuleVersion(ctx.orgId, definition, moduleId, { expectedRevision: Number(module.revision) || undefined, keep: { ...keptOf(module), ...stays } });
  announcePresentation(ctx, moduleId, "published", Number(stored.revision || 0));
  return moduleRow(stored);
}

/** Put away, or taken back. A proposal that shows an archived presentation goes on showing it. */
export async function archivePresentation(ctx: PlatformAuthContext, moduleId: string, archived: boolean) {
  await requirePresentationEditor(ctx);
  const { module } = await loadPresentation(ctx.orgId, moduleId), { id: _id, revision, status: _status, ...record } = module;
  if ((module.status === "archived") === archived) return moduleRow(module);
  return moduleRow(await saveRecord(ctx.orgId, MODULES, moduleId, archived ? { ...record, status: "archived" } : record, Number(revision) || undefined));
}
