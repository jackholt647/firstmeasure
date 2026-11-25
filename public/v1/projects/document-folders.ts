// Folders in a project's Docs tab (GP-272, docs/architecture/project-document-folders.md).
//
// A folder only organizes the Docs tab: where a document sits is kept here, beside the documents, never on them. An
// invoice moved into a folder is the same invoice everywhere else (Finance, receivables, the customer portal), and a
// move writes no document revision. One record per project in the ordinary platform document store (collection
// `project_document_folders`, the file store or Postgres `platform_documents`, no migration):
//
//   { project_id, folders: [{ id, name, parent_id, created_at, created_by_user_id, updated_at }],
//     placements: { "<gallery item key>": "<folder id>" } }
//
// A gallery item key is the Docs tab's own id for an entry (`engine:<document id>`, `invoice:<id>`, an uploaded
// file's id, `roof_report_pdf`); an item with no placement, or whose folder is gone, is at the top. Who changed it
// comes from the verified session. Every write is a read-modify-write on the record's revision, retried on a clash,
// so two people moving documents at once never lose each other's moves. The whole surface is the organization flag
// `documents.project_folders`: with it off the tab shows no folders and the record is left as it was.
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound, PlatformError } from "../platform/errors.js";
import { deleteDocument, listDocuments, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { readProjectForMedia } from "./media-assignment.js";

export const PROJECT_DOCUMENT_FOLDERS_COLLECTION = "project_document_folders";
export const PROJECT_DOCUMENT_FOLDERS_CAPABILITY = "documents.project_folders";
/** The project Docs tab, and the document engine it embeds (which places a document it creates). */
export const PROJECT_DOCUMENT_FOLDER_APPS = ["project.docs", "project.documents"];
export const MAX_FOLDERS = 500;
export const MAX_PLACEMENTS = 5000;
export const MAX_FOLDER_DEPTH = 8;
export const MAX_FOLDER_NAME = 120;
// 200, not more: item keys travel in a JSON body, never in the path.
export const ITEM_KEY_PATTERN = /^[A-Za-z0-9_:.@-]{1,200}$/;
const FOLDER_ID_PATTERN = /^dfo_[a-z0-9]{6,40}$/;

type Obj = JsonObject;
export type ProjectDocumentFolder = { id: string; name: string; parent_id: string | null; created_at: string; created_by_user_id: string; updated_at: string };
export type ProjectDocumentFolders = { folders: ProjectDocumentFolder[]; placements: Record<string, string>; revision: number };
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const clean = (value: unknown) => String(value ?? "").trim();

/** The record id for a project's folders. */
export function foldersDocumentId(projectId: string) {
  return `pdfo_${createHash("sha256").update(clean(projectId)).digest("hex").slice(0, 40)}`;
}

/** A folder name as typed: one line, at most 120 characters; empty is refused. */
export function normalizeFolderName(value: unknown) {
  const name = clean(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!name) throw badRequest("invalid_folder_name", "A folder needs a name.");
  if (name.length > MAX_FOLDER_NAME) throw badRequest("invalid_folder_name", `A folder name is at most ${MAX_FOLDER_NAME} characters.`);
  return name;
}

function normalizeItemKey(value: unknown) {
  const key = clean(value);
  if (!ITEM_KEY_PATTERN.test(key)) throw badRequest("invalid_item_key", "A document key is 1 to 200 characters of letters, digits, _ : . @ or -.");
  return key;
}

/** What is stored, read leniently: a folder whose parent is gone sits at the top; a placement in a missing folder is dropped. */
function view(stored: { revision?: unknown; data?: unknown } | null): ProjectDocumentFolders {
  const data = obj(stored?.data);
  const folders: ProjectDocumentFolder[] = (Array.isArray(data.folders) ? data.folders : [])
    .map((raw) => obj(raw))
    .filter((folder) => FOLDER_ID_PATTERN.test(clean(folder.id)) && clean(folder.name))
    .map((folder) => ({
      id: clean(folder.id),
      name: clean(folder.name),
      parent_id: clean(folder.parent_id) || null,
      created_at: clean(folder.created_at),
      created_by_user_id: clean(folder.created_by_user_id),
      updated_at: clean(folder.updated_at || folder.created_at)
    }));
  const ids = new Set(folders.map((folder) => folder.id));
  folders.forEach((folder) => { if (folder.parent_id && !ids.has(folder.parent_id)) folder.parent_id = null; });
  const placements: Record<string, string> = {};
  Object.entries(obj(data.placements)).forEach(([key, folderId]) => {
    if (ITEM_KEY_PATTERN.test(key) && ids.has(clean(folderId))) placements[key] = clean(folderId);
  });
  return { folders, placements, revision: Number(stored?.revision) || 0 };
}

async function readStored(orgId: string, projectId: string) {
  try { return await readDocument(orgId, PROJECT_DOCUMENT_FOLDERS_COLLECTION, foldersDocumentId(projectId)); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return null; throw error; }
}

/** The project's folders and where its documents sit. The caller has already authorized the project. */
export async function readProjectDocumentFolders(orgId: string, projectId: string) {
  return view(await readStored(orgId, projectId));
}

function depthOf(folders: ProjectDocumentFolder[], id: string | null) {
  let depth = 0;
  for (let at = id; at; at = folders.find((folder) => folder.id === at)?.parent_id || null) {
    depth++;
    if (depth > MAX_FOLDERS) break;
  }
  return depth;
}
/** The folder and every folder inside it. */
function subtree(folders: ProjectDocumentFolder[], id: string) {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    folders.forEach((folder) => { if (folder.parent_id && ids.has(folder.parent_id) && !ids.has(folder.id)) { ids.add(folder.id); grew = true; } });
  }
  return ids;
}
function requireFolder(state: ProjectDocumentFolders, id: unknown) {
  const folder = state.folders.find((entry) => entry.id === clean(id));
  if (!folder) throw notFound("document_folder_not_found", "That folder was not found.");
  return folder;
}
/** A parent named by a request: a folder of this project, or null for the top. */
function requireParent(state: ProjectDocumentFolders, value: unknown) {
  const id = clean(value);
  return id ? requireFolder(state, id).id : null;
}
function requireFreeName(state: ProjectDocumentFolders, parentId: string | null, name: string, exceptId = "") {
  const lower = name.toLocaleLowerCase();
  if (state.folders.some((folder) => folder.id !== exceptId && folder.parent_id === parentId && folder.name.toLocaleLowerCase() === lower)) {
    throw conflict("folder_name_taken", "A folder with that name is already here.");
  }
}

export type FolderEditor = { user_id: string };

/**
 * Applies a change to the project's folders: read, change, write back on the revision read, again on a clash. `change`
 * mutates the state it is given and returns what the caller answers with.
 */
async function mutate<T>(orgId: string, projectId: string, editor: FolderEditor, change: (state: ProjectDocumentFolders) => T) {
  for (let attempt = 0; ; attempt++) {
    const stored = await readStored(orgId, projectId);
    const state = view(stored);
    const result = change(state);
    if (state.folders.length > MAX_FOLDERS) throw badRequest("too_many_folders", `A project can have at most ${MAX_FOLDERS} folders.`);
    if (Object.keys(state.placements).length > MAX_PLACEMENTS) throw badRequest("too_many_placements", "This project has too many documents in folders.");
    try {
      const saved = await upsertDocument(orgId, PROJECT_DOCUMENT_FOLDERS_COLLECTION, {
        id: foldersDocumentId(projectId),
        ...(state.revision ? { expected_revision: state.revision } : {}),
        data: { project_id: clean(projectId), folders: state.folders, placements: state.placements },
        metadata: { updated_by_user_id: clean(editor.user_id) }
      }, { replace: true, ...(state.revision ? {} : { createOnly: true }) });
      return { result, state: view(saved) };
    } catch (error) {
      // Someone else saved first: read again. A refusal of the change itself (a taken name) is not retried.
      if (attempt < 12 && error instanceof PlatformError && ["revision_conflict", "document_exists"].includes(error.code)) {
        await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

export async function createProjectDocumentFolder(orgId: string, projectId: string, input: { name: unknown; parent_id?: unknown }, editor: FolderEditor) {
  const name = normalizeFolderName(input.name);
  const { result, state } = await mutate(orgId, projectId, editor, (state) => {
    const parentId = requireParent(state, input.parent_id);
    if (depthOf(state.folders, parentId) >= MAX_FOLDER_DEPTH) throw badRequest("folder_too_deep", `Folders go at most ${MAX_FOLDER_DEPTH} deep.`);
    requireFreeName(state, parentId, name);
    const now = new Date().toISOString();
    const folder: ProjectDocumentFolder = { id: `dfo_${randomUUID().replace(/-/g, "").slice(0, 20)}`, name, parent_id: parentId, created_at: now, created_by_user_id: clean(editor.user_id), updated_at: now };
    state.folders.push(folder);
    return folder;
  });
  return { folder: result, ...state };
}

export async function renameProjectDocumentFolder(orgId: string, projectId: string, folderId: string, nameValue: unknown, editor: FolderEditor) {
  const name = normalizeFolderName(nameValue);
  const { result, state } = await mutate(orgId, projectId, editor, (state) => {
    const folder = requireFolder(state, folderId);
    requireFreeName(state, folder.parent_id, name, folder.id);
    folder.name = name;
    folder.updated_at = new Date().toISOString();
    return folder;
  });
  return { folder: result, ...state };
}

/**
 * Deletes a folder and the folders inside it. Nothing in them is deleted: their documents go to the folder's parent
 * (the top for a top-level folder), so a document is never lost or hidden by removing a folder.
 */
export async function deleteProjectDocumentFolder(orgId: string, projectId: string, folderId: string, editor: FolderEditor) {
  const { result, state } = await mutate(orgId, projectId, editor, (state) => {
    const folder = requireFolder(state, folderId);
    const gone = subtree(state.folders, folder.id);
    state.folders = state.folders.filter((entry) => !gone.has(entry.id));
    let moved = 0;
    Object.entries(state.placements).forEach(([key, at]) => {
      if (!gone.has(at)) return;
      moved++;
      if (folder.parent_id) state.placements[key] = folder.parent_id;
      else delete state.placements[key];
    });
    return { deleted: [...gone], moved, to: folder.parent_id };
  });
  return { ...result, ...state };
}

/**
 * Moves documents (`items`, gallery item keys) and folders (`folders`, ids) into a folder, or to the top with `to: null`.
 * A folder cannot go into itself or a folder inside it, nor deeper than the depth limit, nor beside a same-named one.
 */
export async function moveIntoProjectDocumentFolder(orgId: string, projectId: string, input: { items?: unknown; folders?: unknown; to?: unknown }, editor: FolderEditor) {
  const items = [...new Set((Array.isArray(input.items) ? input.items : []).map(normalizeItemKey))];
  const folderIds = [...new Set((Array.isArray(input.folders) ? input.folders : []).map(clean).filter(Boolean))];
  if (!items.length && !folderIds.length) throw badRequest("nothing_to_move", "Choose documents or folders to move.");
  if (items.length > MAX_PLACEMENTS) throw badRequest("too_many_placements", "Move fewer documents at once.");
  const { state } = await mutate(orgId, projectId, editor, (state) => {
    const to = requireParent(state, input.to);
    const now = new Date().toISOString();
    folderIds.forEach((id) => {
      const folder = requireFolder(state, id);
      if (to && subtree(state.folders, folder.id).has(to)) throw badRequest("folder_into_itself", "A folder cannot go into itself.");
      if (folder.parent_id === to) return;
      requireFreeName(state, to, folder.name, folder.id);
      const height = Math.max(...[...subtree(state.folders, folder.id)].map((inner) => depthOf(state.folders, inner) - depthOf(state.folders, folder.id) + 1));
      if (depthOf(state.folders, to) + height > MAX_FOLDER_DEPTH) throw badRequest("folder_too_deep", `Folders go at most ${MAX_FOLDER_DEPTH} deep.`);
      folder.parent_id = to;
      folder.updated_at = now;
    });
    items.forEach((key) => {
      if (to) state.placements[key] = to;
      else delete state.placements[key];
    });
    return null;
  });
  return state;
}

/**
 * Project merge: the merged project's folders come along to the survivor. Its folders keep their ids and sit at the
 * survivor's top level (renamed "Name (2)" beside a same-named one); a document placed in both keeps the survivor's
 * place. Reads the collection once per merge, as the markup adapter does (docs/optimization-backlog.md).
 */
export function projectDocumentFoldersAdapter() {
  return {
    id: "project-document-folders",
    async repoint(orgId: string, fromId: string, toId: string) {
      const from = await readStored(orgId, fromId);
      if (!from) return 0;
      const moving = view(from);
      if (!moving.folders.length) {
        await deleteDocument(orgId, PROJECT_DOCUMENT_FOLDERS_COLLECTION, foldersDocumentId(fromId));
        return 0;
      }
      await mutate(orgId, toId, { user_id: "system" }, (state) => {
        const taken = new Set(state.folders.map((folder) => folder.id));
        moving.folders.forEach((folder) => {
          if (taken.has(folder.id)) return;
          let name = folder.name;
          if (!folder.parent_id) {
            for (let n = 2; state.folders.some((entry) => !entry.parent_id && entry.name.toLocaleLowerCase() === name.toLocaleLowerCase()); n++) name = `${folder.name} (${n})`;
          }
          state.folders.push({ ...folder, name });
        });
        Object.entries(moving.placements).forEach(([key, folderId]) => { if (!state.placements[key]) state.placements[key] = folderId; });
        return null;
      });
      await deleteDocument(orgId, PROJECT_DOCUMENT_FOLDERS_COLLECTION, foldersDocumentId(fromId));
      return moving.folders.length;
    }
  };
}

/** Every project's folder record, for checks and tests. */
export async function listProjectDocumentFolderRecords(orgId: string) {
  return (await listDocuments(orgId, PROJECT_DOCUMENT_FOLDERS_COLLECTION).catch(() => [])).map((row) => ({ project_id: clean(obj(row.data).project_id), ...view(row) }));
}

const createBody = z.object({ name: z.string().max(400), parent_id: z.string().max(60).nullable().optional() }).passthrough();
const renameBody = z.object({ name: z.string().max(400) }).passthrough();
const moveBody = z.object({
  items: z.array(z.string().max(400)).max(MAX_PLACEMENTS).optional(),
  folders: z.array(z.string().max(60)).max(MAX_FOLDERS).optional(),
  to: z.string().max(60).nullable().optional()
}).passthrough();

const editorOf = (ctx: PlatformAuthContext): FolderEditor => ({ user_id: clean(ctx.userId) });

/** Browser routes, inside the /v1/platform plugin (PlatformAPI.projectDocumentFolders in platform-api.js). */
export function registerProjectDocumentFolderRoutes(app: FastifyInstance) {
  const params = (request: FastifyRequest) => {
    const p = obj(request.params);
    return { orgId: clean(p.orgId), projectId: clean(p.projectId), folderId: clean(p.folderId) };
  };
  const base = "/organizations/:orgId/projects/:projectId/document-folders";
  const writer = async (request: FastifyRequest) => {
    const { orgId, projectId } = params(request);
    const ctx = await requirePlatformAuth(request, { app: PROJECT_DOCUMENT_FOLDER_APPS, orgId, csrf: true, capability: PROJECT_DOCUMENT_FOLDERS_CAPABILITY });
    const { data } = await readProjectForMedia(ctx, projectId, "manage_projects");
    return { ctx, projectId: clean(data.id) || projectId };
  };
  app.get(base, async (request) => {
    const { orgId, projectId } = params(request);
    const ctx = await requirePlatformAuth(request, { app: PROJECT_DOCUMENT_FOLDER_APPS, orgId, capability: PROJECT_DOCUMENT_FOLDERS_CAPABILITY });
    const { data } = await readProjectForMedia(ctx, projectId, "view_projects");
    return { ok: true, ...(await readProjectDocumentFolders(ctx.orgId, clean(data.id) || projectId)) };
  });
  app.post(base, async (request, reply) => {
    const { ctx, projectId } = await writer(request);
    const body = createBody.parse(request.body ?? {});
    reply.code(201);
    return { ok: true, ...(await createProjectDocumentFolder(ctx.orgId, projectId, body, editorOf(ctx))) };
  });
  app.patch(`${base}/:folderId`, async (request) => {
    const { ctx, projectId } = await writer(request);
    const body = renameBody.parse(request.body ?? {});
    return { ok: true, ...(await renameProjectDocumentFolder(ctx.orgId, projectId, params(request).folderId, body.name, editorOf(ctx))) };
  });
  app.delete(`${base}/:folderId`, async (request) => {
    const { ctx, projectId } = await writer(request);
    return { ok: true, ...(await deleteProjectDocumentFolder(ctx.orgId, projectId, params(request).folderId, editorOf(ctx))) };
  });
  app.post(`${base}/move`, async (request) => {
    const { ctx, projectId } = await writer(request);
    const body = moveBody.parse(request.body ?? {});
    return { ok: true, ...(await moveIntoProjectDocumentFolder(ctx.orgId, projectId, body, editorOf(ctx))) };
  });
}
