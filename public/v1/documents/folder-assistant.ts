// Documents kept in a folder of Templates (a letterhead, a warranty card, a hiring form: designed documents that are
// not made for a job) in the shared FirstMate assistant, and the workspace of one of them (config
// `flow_template/folder_document_edit`, subject `folder_document`, one conversation per document).
//
// The tools save through the folder's own writer (storage.ts patchDocumentFolderItem), which keeps every earlier
// version, on the revision they read; the open editor takes the change in after the reply. A marketing piece is an
// item of the Marketing folder with rules of its own, so it is changed with the marketing_* tools instead.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { noteChange, noteDone, registerEditorFlow, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing, type EditorRecord } from "../flows/editor-assistant.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { pageFacts } from "./document-facts.js";
import { applyLayoutChanges, applyTextEdits, documentPageImages, LAYOUT_OPS, layoutChanges, outline, stylesInUse } from "./editing-assistant.js";
import { pieceOf } from "./marketing/pieces.js";
import { FMDocModel } from "./schemas.js";
import { createDocumentFolderItem, listDocumentFolderItems, listDocumentFolders, MARKETING_FOLDER_ID, patchDocumentFolderItem, readDocumentFolder, readDocumentFolderItem } from "./storage.js";
import { documentStyles } from "./style-assistant.js";
import { scheduleThumbnail } from "./thumbnails.js";
import { sampledWidgetData, sampleParams } from "./widgets/samples.js";

export const FOLDER_DOCUMENT_EDIT_FLOW_ID = "folder_document_edit";
const SUBJECT = `agentic-flow:${FOLDER_DOCUMENT_EDIT_FLOW_ID}:`, UNDO_KIND = "folder_document", PERMISSION = "manage_company_settings";
const DESIGNED = ["document", "visual_document"];

/** Whoever may change what is in this folder, as the folder routes ask (documents/api.ts). */
export async function requireFolderEditing(ctx: PlatformAuthContext, folderId: string) {
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required to change these documents.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.studio);
  const folder = await readDocumentFolder(ctx.orgId, folderId);
  if (folder.system !== true) await requireCapability(ctx, DOCUMENT_CAPABILITIES.customFolders);
  return folder;
}
/** A designed document in a folder, for someone who may change it. */
export async function requireFolderDocumentEditing(ctx: PlatformAuthContext, itemId: string) {
  const item = await readDocumentFolderItem(ctx.orgId, itemId), folder = await requireFolderEditing(ctx, cleanText(item.folder_id));
  if (pieceOf(item)) throw badRequest("folder_document_is_marketing", "This is a marketing piece: change it with the marketing tools.");
  if (!DESIGNED.includes(cleanText(item.item_type)) || cleanText(item.status) === "archived") throw badRequest("folder_document_not_designed", `${cleanText(item.name) || "This"} is an uploaded file, so its pages cannot be changed here.`);
  return { item, folder, definition: asObject(item.definition), revision: Number(item.revision || 0) };
}

export async function folderDocumentRecord(ctx: PlatformAuthContext, itemId: string): Promise<EditorRecord | null> {
  const open = itemId ? await requireFolderDocumentEditing(ctx, itemId).catch(() => null) : null;
  if (!open) return null;
  const name = cleanText(open.item.name) || "this document", folder = cleanText(open.folder.label);
  return {
    name,
    facts: { ...pageFacts(open.definition), kind: "document", folder },
    context: `The open document: "${name}" (document ${cleanText(open.item.id)}), kept in the ${folder} folder of Templates. ${asArray(open.definition.pages).length} page(s).

You are beside this document in its editor, where the person can also change it by hand, so read it with folder_document_read before you change it. Change it with the folder_document_* tools: every change is saved and shows in the open editor at once. It is a document of the company's own, not made for a job, so it has no customer, project or price in it.`
  };
}
registerEditorFlow(FOLDER_DOCUMENT_EDIT_FLOW_ID, "item_id", folderDocumentRecord);

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("folder_documents_user", "A signed-in user is required to work with these documents.");
  return run.ctx;
}
const workspaceItem = (run: AgentRun) => { const subject = cleanText(run.scratch.threadSubjectId || run.subjectId); return subject.startsWith(SUBJECT) ? subject.slice(SUBJECT.length) : ""; };
/** Every designed document in a folder, with its folder's name; marketing pieces have tools of their own. */
async function designedItems(orgId: string) {
  const folders = await listDocumentFolders(orgId);
  return (await Promise.all(folders.map(async (folder) => (await listDocumentFolderItems(orgId, cleanText(folder.id))).filter((item) => !pieceOf(item as JsonObject)).map((item) => ({ item: item as JsonObject, folder })))) ).flat();
}
async function open(run: AgentRun, args: JsonObject) {
  const wanted = cleanText(args.document) || workspaceItem(run);
  if (!wanted) throw new Error("Say which document: call folder_documents_list and pass its id or name as document.");
  const direct = await readDocumentFolderItem(run.orgId, wanted).catch(() => null);
  if (direct) return requireFolderDocumentEditing(auth(run), wanted);
  const rows = await designedItems(run.orgId), named = (test: (name: string) => boolean) => rows.filter(({ item }) => test(cleanText(item.name).toLowerCase()));
  const exact = named((name) => name === wanted.toLowerCase()), found = exact.length ? exact : named((name) => name.includes(wanted.toLowerCase()));
  if (!found.length) throw new Error(`There is no document "${wanted}" in the folders. Call folder_documents_list.`);
  if (found.length > 1) throw new Error(`More than one document matches "${wanted}": ${found.slice(0, 8).map(({ item, folder }) => `${cleanText(item.name)} in ${cleanText(folder.label)} (${cleanText(item.id)})`).join(", ")}. Ask which one, or pass its id.`);
  return requireFolderDocumentEditing(auth(run), cleanText(found[0]!.item.id));
}

async function save(run: AgentRun, itemId: string, before: JsonObject, definition: JsonObject, revision: number, note: string) {
  const offer = undoing(run, UNDO_KIND, itemId, revision);
  const saved = await patchDocumentFolderItem(run.orgId, itemId, { definition, expected_revision: revision || undefined }, auth(run));
  scheduleThumbnail(run.orgId, "item", itemId, 4000);
  await rememberEdit(run, UNDO_KIND, itemId, before, Number(saved.revision || 0), offer);
  noteChange(run, note);
  return { ok: true, document: itemId };
}
registerEditorRestore(UNDO_KIND, async (run, itemId, definition) => {
  const { definition: now, revision } = await requireFolderDocumentEditing(auth(run), itemId);
  await save(run, itemId, now, definition, revision, "");
  return { revision };
});

async function pictures(run: AgentRun, item: JsonObject, definition: JsonObject, pages: number[] = []) {
  // Drawn as its card and its editor draw it (thumbnails.ts `item`).
  const document: JsonObject = { document_type: "generic", status: "draft", title: cleanText(item.name), ...(Object.keys(asObject(definition.params)).length ? { params: sampleParams(definition) } : {}), ...(Object.keys(asObject(definition.theme_ref)).length ? { theme_ref: definition.theme_ref } : {}) };
  const drawn = await documentPageImages(run.orgId, document, pages.length ? pages : [1, 2, 3, 4], definition, (data, resolved) => sampledWidgetData(run.orgId, definition, resolved, data));
  if (!drawn.images.length) return toolError(drawn.error || "The document has no pages to show.");
  return { pages: drawn.pageCount, shown: drawn.images.map((entry) => entry.page), ...(drawn.layoutProblems.length ? { to_fix: drawn.layoutProblems } : {}), model_images: drawn.images.map((entry) => entry.image) };
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject) => Promise<JsonObject>): AgentTool {
  return {
    name, description, permission: PERMISSION,
    parameters: { type: "object", properties: write ? summarized(properties) : properties, required, additionalProperties: false },
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args) {
      try { return await execute(run, write ? takeSummary(run, args) : args); } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}
const documentProp: JsonObject = { type: "string", description: "The document's id or name. Leave out beside an open one." };

export const folderDocumentTools: AgentTool[] = [
  tool("folder_documents_list", "The folders of Templates and the company's own documents kept in them (not made for a job: a letterhead, a warranty card, a hiring form), uploads included. Marketing pieces are listed by marketing_list.", {}, [], false, async (run) => {
    const rows = await designedItems(run.orgId), folders = await listDocumentFolders(run.orgId);
    return { folders: folders.filter((folder) => cleanText(folder.id) !== MARKETING_FOLDER_ID).map((folder) => ({ folder_id: cleanText(folder.id), name: cleanText(folder.label) })),
      documents: rows.map(({ item, folder }) => ({ document: cleanText(item.id), name: cleanText(item.name), folder: cleanText(folder.label), kind: DESIGNED.includes(cleanText(item.item_type)) ? "designed" : "uploaded file", tags: asArray(item.tags), updated_at: cleanText(item.updated_at) })) };
  }),
  tool("folder_document_read", "Read a document kept in a folder: its pages and every node on them (id, type, text, font) and the styles it uses.", { document: documentProp }, [], false, async (run, args) => {
    const { item, folder, definition } = await open(run, args), paper = FMDocModel.paperDimensions(definition);
    return { document: cleanText(item.id), name: cleanText(item.name), folder: cleanText(folder.label), theme: cleanText(asObject(definition.theme_ref).theme_id) || "company default", paper: { ...asObject(asObject(definition.settings).paper), w_pt: paper.w_pt, h_pt: paper.h_pt }, ...stylesInUse(definition), pages: outline(definition, definition) };
  }),
  tool("folder_document_view", "Look at a folder document's pages as pictures, drawn exactly as its PDF is (up to 4 pages per call). Look after every visual change.", { document: documentProp, pages: { type: "array", items: { type: "integer" }, description: "Page numbers (1-based). Default: the first 4." } }, [], false, async (run, args) => {
    const { item, definition } = await open(run, args);
    return pictures(run, item, definition, asArray(args.pages).map(Number).filter((page) => page >= 1).slice(0, 4));
  }),
  tool("folder_document_edit_text", "Change a folder document's wording. Each edit names a text node (folder_document_read) and either find/replace (keeps everything else in it) or text (the whole new text; paragraphs separated by blank lines, the node's style kept).", {
    document: documentProp, edits: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }
  }, ["edits"], true, async (run, args) => {
    const { item, definition: stored, revision } = await open(run, args), definition = FMDocModel.deepClone(stored) as JsonObject;
    applyTextEdits(definition, asArray(args.edits));
    return save(run, cleanText(item.id), stored, definition, revision, "Changed a document's wording.");
  }),
  tool("folder_document_layout", `Change a folder document's layout, or its theme. Changes apply in order; node ids come from folder_document_read (new nodes' ids are returned). It answers with the pages. Ops:
${LAYOUT_OPS}`, { document: documentProp, changes: layoutChanges, theme: { type: "string", description: "Draw it in this theme (a theme's name or id), or \"default\" for the company's." } }, [], true, async (run, args) => {
    const { item, definition: stored, revision } = await open(run, args), definition = FMDocModel.deepClone(stored) as JsonObject;
    const changes = asArray(args.changes).map(asObject).slice(0, 40), theme = cleanText(args.theme);
    if (!changes.length && !theme) return toolError("Say what to change.");
    if (theme) {
      const themes = await documentStyles(run.orgId), found = themes.find((entry) => entry.id === theme || entry.name.toLowerCase() === theme.toLowerCase());
      if (!found && !/default$/i.test(theme)) return toolError(`There is no theme "${theme}". The themes: ${themes.map((entry) => entry.name).join(", ")}, or default.`);
      definition.theme_ref = found ? { theme_id: found.id } : null;
    }
    const { created, sizes } = changes.length ? await applyLayoutChanges(run.orgId, definition, changes) : { created: [] as string[], sizes: [] as JsonObject[] };
    const saved = await save(run, cleanText(item.id), stored, definition, revision, "Changed a document's layout.");
    return { ...saved, ...(created.length ? { new_ids: created } : {}), ...(sizes.length ? { text_sizes: sizes } : {}), ...await pictures(run, item, definition).catch(() => ({})) };
  }),
  tool("folder_document_create", "Start a new, blank document in a folder of Templates (then fill it with folder_document_layout and look at it). For something printed to advertise use marketing_make or marketing_new_design; for documents made for jobs a template (document_template_create).", { name: { type: "string" }, folder: { type: "string", description: "The folder's name or id (folder_documents_list)." } }, ["name", "folder"], true, async (run, args) => {
    const wanted = cleanText(args.folder).toLowerCase(), folder = (await listDocumentFolders(run.orgId)).find((entry) => cleanText(entry.id).toLowerCase() === wanted || cleanText(entry.label).toLowerCase() === wanted);
    if (!folder) return toolError(`There is no folder "${cleanText(args.folder)}". Call folder_documents_list.`);
    await requireFolderEditing(auth(run), cleanText(folder.id));
    const name = cleanText(args.name).slice(0, 300);
    if (!name) return toolError("Give the document a name.");
    const item = await createDocumentFolderItem(run.orgId, cleanText(folder.id), { item_type: "document", name, definition: FMDocModel.createBlankDocument({ name }) as JsonObject }, auth(run));
    scheduleThumbnail(run.orgId, "item", cleanText(item.id), 4000);
    noteDone(run, `Added ${name} to ${cleanText(folder.label)}.`);
    return { ok: true, document: cleanText(item.id), pages: asArray(asObject(item.definition).pages).map((page) => cleanText(asObject(page).id)), open: `/portal/?tab=documents_studio&studioSection=folder&studioFolder=${cleanText(folder.id)}` };
  })
];

export const folderDocumentInstructions = `## Documents kept in folders
Templates also has folders of the company's own documents that belong to no job (a letterhead, a warranty card, a hiring form). Find them with folder_documents_list, read one with folder_document_read, change it with folder_document_edit_text and folder_document_layout, look with folder_document_view. A document made for a job is changed with document_edit; what new ones are made from is a template (document_template_*).`;
