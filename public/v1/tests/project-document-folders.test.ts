// Folders in a project's Docs tab (GP-272): projects/document-folders.ts. Making, renaming, nesting, moving and
// deleting folders, who may, the flag, concurrent moves and a project merge.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
type Json = Record<string, any>;

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, options: { csrf?: boolean } = {}) => {
    const sendCsrf = options.csrf !== false && csrf && !["GET", "HEAD"].includes(method);
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(sendCsrf ? { "x-platform-csrf": csrf } : {}) } });
    const setCookie = response.headers["set-cookie"];
    const session = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (session || csrfCookie) {
      cookie = [session || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-document-folders-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.FIRSTMEASURE_JOB_WORKERS = "0";
  process.env.V1_LOG_LEVEL = "error";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.MESSAGING_STORAGE_ROOT = path.join(storageRoot, "messaging");
  process.env.CHANNELS_STORAGE_ROOT = path.join(storageRoot, "channels");
  process.env.CALLS_STORAGE_ROOT = path.join(storageRoot, "calls");
  process.env.INTERNAL_STORAGE_ROOT = path.join(storageRoot, "internal");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  const { closeChannelsDatabase } = await import("../channels/storage.js");
  const { closeCallsDatabase } = await import("../calls/storage.js");
  await closeChannelsDatabase();
  await closeCallsDatabase();
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) {
    try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (error: any) { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; }
  }
});

async function registerOwner(label: string, flags: Json = { "documents.project_folders": true }) {
  const client = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `folders-${label}-${suffix}@example.test`, password: "correct horse battery staple",
    name: `Folders ${label}`, company: `Folders ${label} Org`, organization_id: `org_folders_${label}_${suffix}`
  });
  const orgId = String(registered.organization.id), userId = String(registered.user.id);
  await enableExpandedPlatformFixture(orgId, { "platform.project_docs": true, "platform.documents": true, ...flags });
  const storage = await import("../platform/storage.js");
  const user = await storage.readDocument(orgId, "users", userId);
  const setPermissions = (overrides: Json) => storage.upsertDocument(orgId, "users", { id: userId, data: { ...user.data, permission_overrides: overrides } });
  const url = (projectId: string, rest = "") => `/v1/platform/organizations/${orgId}/projects/${encodeURIComponent(projectId)}/document-folders${rest}`;
  return { client, orgId, userId, setPermissions, url, storage };
}

test("folders are made, renamed, nested, moved into and deleted without losing a document (GP-272)", async () => {
  const { client, orgId, userId, url, storage } = await registerOwner("owner");
  await storage.upsertDocument(orgId, "projects", { id: "p_docs", data: { title: "Docs project", branch_id: "default" } });

  assert.deepEqual(await client.request("GET", url("p_docs")), { ok: true, folders: [], placements: {}, revision: 0 }, "nothing yet");

  const made = await client.request("POST", url("p_docs"), { name: "  Permits \n 2026 ", created_by_user_id: "forged", parent_id: null });
  assert.equal(made.folder.name, "Permits 2026", "one line, trimmed");
  assert.equal(made.folder.parent_id, null);
  assert.equal(made.folder.created_by_user_id, userId, "the maker is the signed-in person");
  assert.match(made.folder.id, /^dfo_[a-z0-9]+$/);
  const permits = made.folder.id;
  assert.equal((await client.raw("POST", url("p_docs"), { name: "permits 2026" })).statusCode, 409, "a name is taken beside a same-named folder, in any case");
  assert.equal((await client.raw("POST", url("p_docs"), { name: "   " })).statusCode, 400, "a folder needs a name");
  assert.equal((await client.raw("POST", url("p_docs"), { name: "x".repeat(121) })).statusCode, 400);
  assert.equal((await client.raw("POST", url("p_docs"), { name: "Nowhere", parent_id: "dfo_missing00" })).statusCode, 404, "a parent must be one of the project's folders");

  const inner = (await client.request("POST", url("p_docs"), { name: "Signed", parent_id: permits })).folder.id;
  const other = (await client.request("POST", url("p_docs"), { name: "Invoices" })).folder.id;
  assert.equal((await client.request("POST", url("p_docs"), { name: "Permits 2026", parent_id: other })).folder.parent_id, other, "the same name in another folder is fine");

  // Documents of every kind are keys of the Docs tab: a document made here, an invoice, an upload, a delivered report.
  let state = await client.request("POST", url("p_docs", "/move"), { items: ["engine:doc_1", "invoice:inv_9", "media_ABC.pdf"], to: inner });
  assert.deepEqual(state.placements, { "engine:doc_1": inner, "invoice:inv_9": inner, "media_ABC.pdf": inner });
  state = await client.request("POST", url("p_docs", "/move"), { items: ["invoice:inv_9", "roof_report_pdf"], to: other });
  assert.equal(state.placements["invoice:inv_9"], other, "a move replaces the old place");
  state = await client.request("POST", url("p_docs", "/move"), { items: ["roof_report_pdf"], to: null });
  assert.equal(state.placements.roof_report_pdf, undefined, "to the top is no placement");
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { items: ["bad key"], to: other })).statusCode, 400);
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { items: [], to: other })).statusCode, 400, "nothing to move");
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { items: ["engine:doc_2"], to: "dfo_missing00" })).statusCode, 404);

  // Folders move too, never into themselves.
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { folders: [permits], to: inner })).statusCode, 400, "not into a folder inside it");
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { folders: [permits], to: permits })).statusCode, 400, "not into itself");
  assert.equal((await client.raw("POST", url("p_docs", "/move"), { folders: [permits], to: other })).statusCode, 409, "not beside a same-named folder");
  const renamed = await client.request("PATCH", url("p_docs", `/${permits}`), { name: "Permits" });
  assert.equal(renamed.folder.name, "Permits");
  assert.equal((await client.raw("PATCH", url("p_docs", `/${inner}`), { name: "" })).statusCode, 400);
  state = await client.request("POST", url("p_docs", "/move"), { folders: [permits], to: other });
  assert.equal(state.folders.find((folder: Json) => folder.id === permits).parent_id, other);

  // Deleting a folder deletes the folders in it, never a document: they go to the deleted folder's parent.
  const removed = await client.request("DELETE", url("p_docs", `/${permits}`));
  assert.deepEqual(removed.deleted.sort(), [inner, permits].sort());
  assert.equal(removed.moved, 2);
  assert.deepEqual(removed.placements, { "engine:doc_1": other, "invoice:inv_9": other, "media_ABC.pdf": other });
  const top = await client.request("DELETE", url("p_docs", `/${other}`));
  assert.deepEqual(top.placements, {}, "a top-level folder's documents go to the top");
  assert.deepEqual(top.folders, []);
  assert.equal((await client.raw("DELETE", url("p_docs", `/${other}`))).statusCode, 404);

  // Kept beside the documents, never on them: no project or document record was written by any of it.
  const project = await storage.readDocument(orgId, "projects", "p_docs");
  assert.equal(project.revision, 1, "the project was not written");
  const { foldersDocumentId } = await import("../projects/document-folders.js");
  const stored = await storage.readDocument(orgId, "project_document_folders", foldersDocumentId("p_docs"));
  assert.equal(stored.data.project_id, "p_docs");
  assert.equal(stored.metadata.updated_by_user_id, userId);
});

test("two people moving at once both land; the flag, other organizations and permissions are checked", async () => {
  const owner = await registerOwner("first");
  const stranger = await registerOwner("second");
  await owner.storage.upsertDocument(owner.orgId, "projects", { id: "p_private", data: { title: "Private", branch_id: "default" } });
  const folder = (await owner.client.request("POST", owner.url("p_private"), { name: "Contracts" })).folder.id;
  await Promise.all(Array.from({ length: 6 }, (_, i) => owner.client.request("POST", owner.url("p_private", "/move"), { items: [`engine:doc_${i}`], to: folder })));
  assert.equal(Object.keys((await owner.client.request("GET", owner.url("p_private"))).placements).length, 6, "no move was lost to another");

  assert.equal((await app.inject({ method: "GET", url: owner.url("p_private") })).statusCode, 401);
  assert.equal((await stranger.client.raw("GET", owner.url("p_private"))).statusCode, 403, "another organization's path");
  assert.equal((await stranger.client.raw("GET", stranger.url("p_private"))).statusCode, 404, "the project is not in the caller's organization");
  assert.equal((await stranger.client.raw("POST", stranger.url("p_private"), { name: "Taken" })).statusCode, 404);
  assert.equal((await owner.client.raw("POST", owner.url("p_missing"), { name: "Ghost" })).statusCode, 404, "folders never create a project");
  assert.equal((await owner.client.raw("POST", owner.url("p_private"), { name: "No token" }, { csrf: false })).statusCode, 403, "a write needs the CSRF token");

  await owner.setPermissions({ manage_projects: false });
  assert.equal((await owner.client.raw("GET", owner.url("p_private"))).statusCode, 200, "viewing the project is enough to read");
  assert.equal((await owner.client.raw("POST", owner.url("p_private", "/move"), { items: ["engine:doc_x"], to: folder })).statusCode, 403, "moving needs manage_projects");
  await owner.setPermissions({});

  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(owner.orgId, { "documents.project_folders": false });
  assert.equal((await owner.client.raw("GET", owner.url("p_private"))).statusCode, 403, "the flag off: no folders");
  await saveCapabilityValues(owner.orgId, { "documents.project_folders": true });
  assert.equal((await owner.client.request("GET", owner.url("p_private"))).folders.length, 1, "turned on again, the folders are as they were");
});

test("a project merge brings the merged project's folders to the survivor", async () => {
  const { orgId } = await registerOwner("merge");
  const store = await import("../projects/document-folders.js");
  const editor = { user_id: "u_merge" };
  const kept = (await store.createProjectDocumentFolder(orgId, "p_survivor", { name: "Photos" }, editor)).folder;
  await store.moveIntoProjectDocumentFolder(orgId, "p_survivor", { items: ["engine:shared"], to: kept.id }, editor);
  const merged = (await store.createProjectDocumentFolder(orgId, "p_merged", { name: "photos" }, editor)).folder;
  await store.moveIntoProjectDocumentFolder(orgId, "p_merged", { items: ["engine:shared", "engine:own"], to: merged.id }, editor);

  const { projectReferenceAdapters } = await import("../contacts/references.js");
  const adapter = projectReferenceAdapters().find((entry) => entry.id === "project-document-folders");
  assert.ok(adapter, "registered with the project merge");
  assert.equal(await adapter!.repoint(orgId, "p_merged", "p_survivor"), 1);
  const survivor = await store.readProjectDocumentFolders(orgId, "p_survivor");
  assert.deepEqual(survivor.folders.map((folder) => folder.name).sort(), ["Photos", "photos (2)"]);
  assert.equal(survivor.placements["engine:shared"], kept.id, "the survivor's place wins");
  assert.equal(survivor.placements["engine:own"], merged.id);
  assert.equal((await store.readProjectDocumentFolders(orgId, "p_merged")).revision, 0, "moved, not copied");
});
