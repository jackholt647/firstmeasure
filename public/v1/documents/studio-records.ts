// What a person does to a whole record from its card or its editor's menu, for everything a visual editor opens (GP-758,
// docs/architecture/visual-editors.md "The assistant in every editor"): name it, tag it, copy it, put it away and take
// it back, drop its unpublished changes, go back to an earlier version, make it the standard one. One adapter per kind,
// each calling the service its own editor's buttons call, with the access that service's routes ask for. The published
// actions studio.records.* (studio-records-publication.ts) and the assistant's studio_record tools are the callers.
//
// Going back to an earlier version makes it the record's draft where the kind has drafts, so nothing customers see
// changes until it is published. Deleting for good is only for what has no archive (a form, a page, a message template).

import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import * as store from "./storage.js";

export const STUDIO_RECORD_KINDS = ["document_template", "marketing_design", "document", "folder_document", "marketing_piece", "presentation", "theme", "website_page", "portal_page", "form", "workflow", "call_script", "staff_workflow", "message"] as const;
export type StudioRecordKind = typeof STUDIO_RECORD_KINDS[number];
export const STUDIO_RECORD_CHANGES = ["rename", "tags", "duplicate", "archive", "restore", "discard_draft", "restore_version", "make_default", "move", "delete"] as const;
export type StudioRecordChange = typeof STUDIO_RECORD_CHANGES[number];
export type StudioRecord = { kind: StudioRecordKind; id: string; name: string; status: "active" | "archived"; tags: string[]; has_draft: boolean; is_default?: boolean; in?: string; updated_at: string };
export type StudioRecordVersion = { version: string; saved_at: string; saved_by: string; current: boolean };
export type StudioRecordInput = { name?: string; tags?: string[]; version?: string; folder?: string };

type Adapter = {
  /** What this kind can have done to it, as its editor offers. */
  changes: readonly StudioRecordChange[];
  access(ctx: PlatformAuthContext): Promise<void>;
  list(ctx: PlatformAuthContext, options: { archived: boolean; project_id?: string }): Promise<StudioRecord[]>;
  read(ctx: PlatformAuthContext, id: string): Promise<StudioRecord>;
  versions?(ctx: PlatformAuthContext, id: string): Promise<StudioRecordVersion[]>;
  /** Answers the record as it is now; a copy answers the copy. */
  change(ctx: PlatformAuthContext, id: string, change: StudioRecordChange, input: StudioRecordInput): Promise<StudioRecord>;
};

const has = (value: unknown) => Object.keys(asObject(value)).length > 0;
const tagsOf = (row: JsonObject) => asArray(row.tags).map(cleanText).filter(Boolean);
const statusOf = (row: JsonObject) => cleanText(row.status) === "archived" ? "archived" as const : "active" as const;
const copyName = (name: string) => `${name || "Untitled"} (copy)`;
const needs = (value: unknown, what: string) => { const text = cleanText(value); if (!text) throw badRequest("studio_record_input", `Say ${what}.`); return text; };
const cannot = (what: string): never => { throw badRequest("studio_record_change", what); };
async function studio(ctx: PlatformAuthContext, capability: string = DOCUMENT_CAPABILITIES.studio) {
  if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required for this.");
  await requireCapability(ctx, capability);
}
const versionRows = async (orgId: string, rows: JsonObject[], current: number): Promise<StudioRecordVersion[]> => {
  const names = await (await import("./versions/service.js")).personNames(orgId, rows.map((row) => cleanText(row.published_by || row.saved_by)));
  return rows.map((row) => ({ version: cleanText(row.version), saved_at: cleanText(row.published_at || row.saved_at), saved_by: names.get(cleanText(row.published_by || row.saved_by)) || "", current: Number(row.version) === current }));
};

// ---- Templates and marketing designs ------------------------------------------------------------------------------------

function templates(kind: "document_template" | "marketing_design"): Adapter {
  const marketing = kind === "marketing_design", drafts = () => import("./template-drafts.js");
  const view = (row: JsonObject): StudioRecord => ({ kind, id: cleanText(row.id), name: cleanText(row.name), status: statusOf(row), tags: tagsOf(row), has_draft: row.has_draft === true || has(asObject(row.draft).definition), is_default: asObject(row.metadata).default_for_type === true, in: marketing ? "" : cleanText(row.document_type), updated_at: cleanText(row.updated_at) });
  const read = async (ctx: PlatformAuthContext, id: string) => {
    const row = await store.readDocumentTemplate(ctx.orgId, id) as JsonObject;
    if ((cleanText(row.document_type) === "marketing") !== marketing) throw notFound("studio_record_not_found", `That is not a ${marketing ? "marketing design" : "document template"}.`);
    return row;
  };
  return {
    changes: ["rename", "tags", "duplicate", "archive", "restore", "discard_draft", "restore_version", ...(marketing ? [] : ["make_default" as const])],
    access: (ctx) => studio(ctx),
    async list(ctx, { archived }) {
      await (await import("./library-copies.js")).ensureDefaultDocumentAssets(ctx.orgId);
      return (await store.listDocumentTemplates(ctx.orgId, archived ? { status: "archived" } : {})).map(asObject).filter((row) => (cleanText(row.document_type) === "marketing") === marketing).map(view);
    },
    read: async (ctx, id) => view(await read(ctx, id)),
    async versions(ctx, id) { const row = await read(ctx, id); return versionRows(ctx.orgId, await store.listDocumentTemplateVersions(ctx.orgId, id) as JsonObject[], Number(row.current_version || 0)); },
    async change(ctx, id, change, input) {
      const row = await read(ctx, id), patch = async (body: JsonObject) => view(await store.patchDocumentTemplate(ctx.orgId, id, body, ctx) as JsonObject);
      if (change === "rename") return patch({ name: needs(input.name, "the new name") });
      if (change === "tags") return patch({ tags: input.tags || [] });
      if (change === "archive") return view(await store.archiveDocumentTemplate(ctx.orgId, id, ctx) as JsonObject);
      if (change === "restore") return patch({ status: Number(row.current_version || 0) ? "active" : "draft" });
      if (change === "discard_draft") { await (await drafts()).discardTemplateDraft(ctx, id); return view(await read(ctx, id)); }
      if (change === "duplicate") {
        const { definition } = await (await drafts()).readTemplateForEditing(ctx.orgId, id);
        return view(await store.createDocumentTemplate(ctx.orgId, { name: cleanText(input.name) || copyName(cleanText(row.name)), tags: tagsOf(row), document_type: cleanText(row.document_type) || "generic", definition }, ctx) as JsonObject);
      }
      if (change === "restore_version") {
        const version = asObject(await store.readDocumentTemplateVersion(ctx.orgId, id, Number(needs(input.version, "which version (studio.records.versions)"))));
        if (!has(version.definition)) throw notFound("studio_record_version_not_found", "That version was not found.");
        await (await drafts()).saveTemplateDraft(ctx, id, asObject(version.definition));
        return view(await read(ctx, id));
      }
      // The standard one for its kind of document: this one is, and no other (Template Studio's Make default).
      const saved = await patch({ metadata: { ...asObject(row.metadata), default_for_type: true } });
      for (const peer of (await store.listDocumentTemplates(ctx.orgId)).map(asObject)) if (cleanText(peer.id) !== id && cleanText(peer.document_type).toLowerCase() === cleanText(row.document_type).toLowerCase() && asObject(peer.metadata).default_for_type === true) await store.patchDocumentTemplate(ctx.orgId, cleanText(peer.id), { metadata: { ...asObject(peer.metadata), default_for_type: false } }, ctx);
      return saved;
    }
  };
}

const themes: Adapter = (() => {
  const view = (row: JsonObject): StudioRecord => ({ kind: "theme", id: cleanText(row.id), name: cleanText(row.name), status: statusOf(row), tags: tagsOf(row), has_draft: has(asObject(row.draft).definition), updated_at: cleanText(row.updated_at) });
  const read = async (ctx: PlatformAuthContext, id: string) => await store.readDocumentTheme(ctx.orgId, id) as JsonObject;
  const drafts = () => import("./theme-drafts.js");
  return {
    changes: ["rename", "tags", "duplicate", "archive", "restore", "discard_draft", "restore_version"],
    access: (ctx) => studio(ctx, DOCUMENT_CAPABILITIES.themeAuthoring),
    async list(ctx, { archived }) {
      await (await import("./library-copies.js")).ensureDefaultDocumentAssets(ctx.orgId);
      return (await store.listDocumentThemes(ctx.orgId, archived ? { status: "archived" } : {})).map(asObject).map(view);
    },
    read: async (ctx, id) => view(await read(ctx, id)),
    async versions(ctx, id) { const row = await read(ctx, id); return versionRows(ctx.orgId, await store.listDocumentThemeVersions(ctx.orgId, id) as JsonObject[], Number(row.current_version || 0)); },
    async change(ctx, id, change, input) {
      const row = await read(ctx, id), patch = async (body: JsonObject) => view(await store.patchDocumentTheme(ctx.orgId, id, body, ctx) as JsonObject);
      if (change === "rename") return patch({ name: needs(input.name, "the new name") });
      if (change === "tags") return patch({ tags: input.tags || [] });
      if (change === "archive") return view(await store.archiveDocumentTheme(ctx.orgId, id, ctx) as JsonObject);
      if (change === "restore") return patch({ status: Number(row.current_version || 0) ? "active" : "draft" });
      if (change === "discard_draft") { await (await drafts()).discardThemeDraft(ctx, id); return view(await read(ctx, id)); }
      if (change === "duplicate") {
        const { definition } = await (await drafts()).readThemeForEditing(ctx.orgId, id);
        return view(await store.createDocumentTheme(ctx.orgId, { name: cleanText(input.name) || copyName(cleanText(row.name)), tags: tagsOf(row), definition, use_company_defaults: false }, ctx) as JsonObject);
      }
      const version = asObject(await store.readDocumentThemeVersion(ctx.orgId, id, Number(needs(input.version, "which version (studio.records.versions)"))));
      if (!has(version.definition)) throw notFound("studio_record_version_not_found", "That version was not found.");
      await (await drafts()).saveThemeDraft(ctx, id, asObject(version.definition));
      return view(await read(ctx, id));
    }
  };
})();

// ---- Workflows and call scripts: one store, two purposes ----------------------------------------------------------------

function workflows(kind: "workflow" | "call_script"): Adapter {
  const script = kind === "call_script", publish = () => import("./workflows/publish.js");
  const view = (row: JsonObject): StudioRecord => ({ kind, id: cleanText(row.id), name: cleanText(row.name), status: statusOf(row), tags: tagsOf(row), has_draft: asArray(asObject(asObject(row.draft).definition).steps).length > 0 || asArray(asObject(row.draft).pages).length > 0, updated_at: cleanText(row.updated_at) });
  const read = async (ctx: PlatformAuthContext, id: string) => {
    const row = await store.readDocumentWorkflow(ctx.orgId, id) as JsonObject;
    if ((cleanText(row.purpose) === "call_script") !== script) throw notFound("studio_record_not_found", `That is not a ${script ? "call script" : "document workflow"}.`);
    return row;
  };
  return {
    changes: ["rename", "tags", "duplicate", "archive", "restore", "discard_draft", "restore_version"],
    access: async (ctx) => script ? (await import("../comms/calls/script-workflows.js")).requireCallScriptEditor(ctx) : studio(ctx, DOCUMENT_CAPABILITIES.workflowAuthoring),
    list: async (ctx, { archived }) => (await store.listDocumentWorkflows(ctx.orgId, { purpose: script ? "call_script" : "document", ...(archived ? { status: "archived" } : {}) })).map(asObject).map(view),
    read: async (ctx, id) => view(await read(ctx, id)),
    async versions(ctx, id) { const row = await read(ctx, id); return versionRows(ctx.orgId, await store.listDocumentWorkflowVersions(ctx.orgId, id) as JsonObject[], Number(row.current_version || 0)); },
    async change(ctx, id, change, input) {
      const row = await read(ctx, id), { patchWorkflow } = await publish(), patch = async (body: JsonObject) => view(await patchWorkflow(ctx, id, body) as JsonObject);
      const published = async (version?: number) => asObject(asObject(await store.readDocumentWorkflowVersion(ctx.orgId, id, version)).definition);
      if (change === "rename") return patch({ name: needs(input.name, "the new name") });
      if (change === "tags") return patch({ tags: input.tags || [] });
      if (change === "archive") return patch({ status: "archived" });
      if (change === "restore") return patch({ status: Number(row.current_version || 0) ? "active" : "draft" });
      if (change === "discard_draft") { if (!Number(row.current_version || 0)) cannot("It was never published, so there is nothing to go back to."); return patch({ draft: null }); }
      if (change === "duplicate") {
        const drafted = asObject(asObject(row.draft).definition), definition = asArray(drafted.steps).length ? drafted : Number(row.current_version || 0) ? await published(Number(row.current_version)) : {};
        // The copy is a draft of its own: a copied call script is not offered on calls until it is published.
        const made = await store.createDocumentWorkflow(ctx.orgId, { name: cleanText(input.name) || copyName(cleanText(row.name)), tags: tagsOf(row), ...(script ? { purpose: "call_script" } : {}) }, ctx) as JsonObject;
        return view(await patchWorkflow(ctx, cleanText(made.id), { draft: { definition, saved_at: new Date().toISOString() } }) as JsonObject);
      }
      const definition = await published(Number(needs(input.version, "which version (studio.records.versions)")));
      if (!asArray(definition.steps).length) throw notFound("studio_record_version_not_found", "That version was not found.");
      return patch({ draft: { definition, saved_at: new Date().toISOString() } });
    }
  };
}

/** Staff workflows are flows (flows/service.ts); every save is a version, and only a published one plays. */
const staffWorkflows: Adapter = (() => {
  const service = () => import("../flows/service.js");
  const view = (row: JsonObject): StudioRecord => ({ kind: "staff_workflow", id: cleanText(row.id), name: cleanText(row.name), status: row.archived === true ? "archived" : "active", tags: [], has_draft: Number(row.latest_version || 0) > Number(row.published_version || 0), updated_at: cleanText(row.updated_at) });
  const read = async (ctx: PlatformAuthContext, id: string) => view((await (await service()).listFlows(ctx, { includeArchived: true })).map(asObject).find((row) => cleanText(row.id) === id && cleanText(row.kind) === "workflow") || (() => { throw notFound("studio_record_not_found", "That staff workflow was not found."); })());
  return {
    changes: ["rename", "duplicate", "archive", "restore", "discard_draft", "restore_version"],
    access: async (ctx) => { if (!(await service()).canEditFlows(ctx)) throw forbidden("flows_edit_denied", "Editing workflows needs company settings or communications access."); },
    list: async (ctx, { archived }) => (await (await service()).listFlows(ctx, { includeArchived: true })).map(asObject).filter((row) => cleanText(row.kind) === "workflow" && (row.archived === true) === archived).map(view),
    read,
    async versions(ctx, id) {
      const latest = await (await service()).readFlow(ctx.orgId, id, { latest: true }), { readVersion } = await import("../flows/storage.js");
      const rows = await Promise.all(Array.from({ length: Math.min(30, latest.latest_version) }, (_, index) => readVersion(ctx.orgId, id, latest.latest_version - index)));
      return versionRows(ctx.orgId, rows.filter(Boolean).map((row) => { const entry = asObject(row); return { version: entry.version, published_at: entry.created_at, published_by: entry.author_id }; }), latest.published_version);
    },
    async change(ctx, id, change, input) {
      const flows = await service();
      if (change === "archive" || change === "restore") { await flows.archiveFlow(ctx, id, change === "archive"); return read(ctx, id); }
      const now = await flows.readFlow(ctx.orgId, id, { latest: true }), save = async (definition: unknown, publish: boolean, to = id) => { const saved = await flows.saveFlow(ctx, { ...(to ? { id: to, expected_version: now.latest_version } : {}), definition, publish }); return read(ctx, saved.id); };
      const version = (number: number) => flows.readFlow(ctx.orgId, id, { version: number });
      if (change === "rename") return save({ ...now.definition, name: needs(input.name, "the new name") }, now.latest_version === now.published_version);
      if (change === "duplicate") return save({ ...now.definition, name: cleanText(input.name) || copyName(now.name) }, false, "");
      if (change === "discard_draft") { if (!now.published_version) cannot("It was never published, so there is nothing to go back to."); return now.latest_version === now.published_version ? read(ctx, id) : save((await version(now.published_version)).definition, true); }
      return save((await version(Number(needs(input.version, "which version (studio.records.versions)")))).definition, false);
    }
  };
})();

// ---- Documents of a job, documents in folders, marketing pieces, presentations --------------------------------------------

const documents: Adapter = (() => {
  const view = (row: JsonObject): StudioRecord => ({ kind: "document", id: cleanText(row.id), name: cleanText(row.title), status: ["void", "voided", "canceled"].includes(cleanText(row.status)) ? "archived" : "active", tags: tagsOf(row), has_draft: false, in: cleanText(row.document_type), updated_at: cleanText(row.updated_at) });
  const read = async (ctx: PlatformAuthContext, id: string) => {
    const row = await store.readDocumentInstance(ctx.orgId, id) as JsonObject;
    (await import("./service.js")).requireDocumentDepartmentAccess(ctx, row, "view_projects");
    return row;
  };
  return {
    changes: ["rename", "tags", "duplicate", "restore_version"],
    access: async (ctx) => { if (!hasPermission(ctx, "view_projects")) throw forbidden("permission_denied", "You need access to projects for this."); await requireCapability(ctx, DOCUMENT_CAPABILITIES.app); },
    async list(ctx, { project_id: projectId }) {
      if (!projectId) return cannot("Say whose documents: pass project_id.");
      const { canAccessDepartmentResource } = await import("../platform/auth.js");
      return (await store.listProjectDocuments(ctx.orgId, projectId)).map(asObject).filter((row) => canAccessDepartmentResource(ctx, row, "view_projects")).map(view);
    },
    read: async (ctx, id) => view(await read(ctx, id)),
    async versions(ctx, id) {
      await read(ctx, id);
      const { revisions } = await (await import("./versions/service.js")).listDocumentRevisions(ctx.orgId, id), rows = asArray(revisions).map(asObject);
      return rows.slice(0, 60).map((row, index) => ({ version: cleanText(row.seq), saved_at: cleanText(row.created_at), saved_by: cleanText(row.actor_name || row.actor_label), current: index === 0 }));
    },
    async change(ctx, id, change, input) {
      const row = await read(ctx, id), service = await import("./service.js");
      if (change === "rename") return view(await service.patchDocumentInstance(ctx.orgId, id, { title: needs(input.name, "the new name") }, ctx) as JsonObject);
      if (change === "tags") return view(await service.patchDocumentInstance(ctx.orgId, id, { tags: input.tags || [] }, ctx) as JsonObject);
      if (change === "restore_version") { await (await import("./versions/service.js")).restoreDocumentRevision(ctx.orgId, id, needs(input.version, "which version (studio.records.versions)"), ctx); return view(await read(ctx, id)); }
      // A new draft of the same kind, details, theme and branding, as the document's own Duplicate (project.js duplicateDoc).
      const template = asObject(row.template_ref), workflow = asObject(row.workflow_ref);
      const { document } = await service.createDocumentInstance(ctx.orgId, cleanText(row.project_id), {
        document_type: cleanText(row.document_type) || "generic", title: cleanText(input.name) || copyName(cleanText(row.title)), tags: tagsOf(row), params: asObject(row.params),
        ...(cleanText(template.template_id) ? { template_id: cleanText(template.template_id) } : {}), ...(Number(template.version) > 0 ? { template_version: Number(template.version) } : {}), ...(cleanText(workflow.workflow_id) ? { workflow_id: cleanText(workflow.workflow_id) } : {}),
        ...(has(row.theme_ref) ? { theme_ref: row.theme_ref } : {}), ...(cleanText(asObject(row.branding_ref).branding_id) ? { branding_ref: row.branding_ref } : {})
      }, ctx);
      return view(document);
    }
  };
})();

function folderItems(kind: "folder_document" | "marketing_piece"): Adapter {
  const marketing = kind === "marketing_piece";
  const view = (row: JsonObject, folder = ""): StudioRecord => ({ kind, id: cleanText(row.id), name: cleanText(row.name), status: statusOf(row), tags: tagsOf(row), has_draft: false, ...(folder ? { in: folder } : {}), updated_at: cleanText(row.updated_at) });
  const mine = async (row: JsonObject) => !!(await import("./marketing/pieces.js")).pieceOf(row) === marketing;
  const read = async (ctx: PlatformAuthContext, id: string) => {
    const row = await store.readDocumentFolderItem(ctx.orgId, id) as JsonObject;
    if (!await mine(row)) throw notFound("studio_record_not_found", marketing ? "That is not a marketing piece." : "That is a marketing piece: use kind marketing_piece.");
    await (await import("./folder-assistant.js")).requireFolderEditing(ctx, cleanText(row.folder_id));
    return row;
  };
  return {
    changes: ["rename", "tags", "duplicate", "archive", "restore", ...(marketing ? [] : ["restore_version" as const, "move" as const])],
    access: (ctx) => studio(ctx),
    async list(ctx, { archived }) {
      const rows: StudioRecord[] = [];
      for (const folder of await store.listDocumentFolders(ctx.orgId)) for (const row of (await store.listDocumentFolderItems(ctx.orgId, cleanText(folder.id), archived ? { status: "archived" } : {})).map(asObject)) if (await mine(row)) rows.push(view(row, cleanText(folder.label)));
      return rows;
    },
    read: async (ctx, id) => view(await read(ctx, id)),
    ...(marketing ? {} : { async versions(ctx: PlatformAuthContext, id: string) {
      const now = await read(ctx, id);
      return versionRows(ctx.orgId, [{ version: now.revision, saved_at: now.updated_at, saved_by: now.updated_by_user_id }, ...(await store.listDocumentFolderItemVersions(ctx.orgId, id)).slice(0, 40).map(asObject).map((row) => ({ version: row.source_revision, saved_at: row.updated_at || row.captured_at, saved_by: row.updated_by_user_id }))], Number(now.revision || 0));
    } }),
    async change(ctx, id, change, input) {
      const row = await read(ctx, id), { scheduleThumbnail } = await import("./thumbnails.js");
      const patch = async (body: JsonObject) => view(await store.patchDocumentFolderItem(ctx.orgId, id, body, ctx) as JsonObject);
      if (change === "rename") return patch({ name: needs(input.name, "the new name") });
      if (change === "tags") return patch({ tags: input.tags || [] });
      if (change === "archive") return patch({ status: "archived" });
      if (change === "restore") return patch({ status: "active" });
      if (change === "duplicate") {
        const made = await store.createDocumentFolderItem(ctx.orgId, cleanText(row.folder_id), { item_type: row.item_type, name: cleanText(input.name) || copyName(cleanText(row.name)), tags: tagsOf(row), definition: asObject(row.definition), media_ref: asObject(row.media_ref), ...(marketing ? { piece: asObject(row.piece) } : {}) }, ctx, { piece: marketing }) as JsonObject;
        scheduleThumbnail(ctx.orgId, "item", cleanText(made.id), 2000);
        return view(made);
      }
      if (change === "move") {
        const wanted = needs(input.folder, "which folder").toLowerCase(), folder = (await store.listDocumentFolders(ctx.orgId)).find((entry) => cleanText(entry.id).toLowerCase() === wanted || cleanText(entry.label).toLowerCase() === wanted);
        if (!folder) throw notFound("document_folder_not_found", "That folder was not found.");
        await (await import("./folder-assistant.js")).requireFolderEditing(ctx, cleanText(folder.id));
        return patch({ folder_id: cleanText(folder.id) });
      }
      const wanted = Number(needs(input.version, "which version (studio.records.versions)")), version = (await store.listDocumentFolderItemVersions(ctx.orgId, id)).map(asObject).find((entry) => Number(entry.source_revision) === wanted);
      if (!version) throw notFound("studio_record_version_not_found", "That version was not found.");
      const saved = await patch({ definition: asObject(version.definition), media_ref: asObject(version.media_ref) });
      scheduleThumbnail(ctx.orgId, "item", id, 2000);
      return saved;
    }
  };
}

const presentations: Adapter = (() => {
  const editing = () => import("./modules/presentation-editing.js"), library = () => import("./modules/presentation-library.js");
  const read = async (ctx: PlatformAuthContext, id: string): Promise<StudioRecord> => {
    const service = await editing(), open = await service.requirePresentationEditing(ctx, id), { module } = await service.loadPresentation(ctx.orgId, open.id);
    return { kind: "presentation", id: open.id, name: open.name, status: statusOf(module), tags: tagsOf(module), has_draft: open.has_draft, updated_at: "" };
  };
  return {
    changes: ["rename", "duplicate", "archive", "restore", "discard_draft"],
    access: async (ctx) => (await editing()).requirePresentationEditor(ctx),
    async list(ctx, { archived }) {
      const { userPublicationContext } = await import("../platform/publication/context.js"), { listPresentationModules } = await import("./modules/presentation-service.js");
      return (await listPresentationModules(userPublicationContext(ctx, { executionKind: "module" }), { archived })).map((row) => asObject(row)).map((row) => ({ kind: "presentation" as const, id: cleanText(row.id), name: cleanText(row.name), status: statusOf(row), tags: tagsOf(row), has_draft: row.has_draft === true, updated_at: cleanText(row.updated_at) }));
    },
    read,
    async change(ctx, id, change, input) {
      const service = await library();
      if (change === "duplicate") return read(ctx, cleanText((await service.duplicatePresentation(ctx, id, { name: cleanText(input.name) || undefined })).id));
      if (change === "rename") await service.renamePresentation(ctx, id, needs(input.name, "the new name"));
      else if (change === "discard_draft") await (await editing()).discardPresentationDraft(ctx, id);
      else await service.archivePresentation(ctx, id, change === "archive");
      return read(ctx, id);
    }
  };
})();

// ---- Pages, forms, messages -----------------------------------------------------------------------------------------------

function pages(kind: "website_page" | "portal_page"): Adapter {
  const portal = kind === "portal_page", service = () => import("../websites/service.js"), sites = () => import("../websites/storage.js");
  const wrong = (site: JsonObject) => (cleanText(site.site_kind) === "customer_portal") !== portal;
  const read = async (ctx: PlatformAuthContext, id: string) => {
    const { readPage, readSite } = await sites(), page = await readPage(ctx.orgId, id) as JsonObject, site = await readSite(ctx.orgId, cleanText(page.website_id)) as JsonObject;
    if (wrong(site)) throw notFound("studio_record_not_found", portal ? "That is not a page of the customer portal." : "That is not a website page.");
    return { page, site };
  };
  const view = async (ctx: PlatformAuthContext, page: JsonObject, site: JsonObject): Promise<StudioRecord> => ({ kind, id: cleanText(page.id), name: cleanText(page.title), status: "active", tags: [], has_draft: await (await service()).pageHasUnpublishedChanges(ctx.orgId, page), ...(portal ? {} : { in: cleanText(site.name) }), updated_at: cleanText(page.updated_at) });
  return {
    changes: ["rename", "duplicate", "discard_draft", "restore_version", "delete"],
    access: (ctx) => studio(ctx, "apps.web_editor"),
    async list(ctx, { archived }) {
      const { listSites, listSitePages } = await sites(), rows: StudioRecord[] = [];
      if (archived) return rows;
      await (await service()).ensureDefaultWebsites(ctx.orgId, ctx);
      for (const site of (await listSites(ctx.orgId)).map(asObject)) if (!wrong(site) && cleanText(site.status) !== "archived") for (const page of (await listSitePages(ctx.orgId, cleanText(site.id))).map(asObject)) rows.push(await view(ctx, page, site));
      return rows;
    },
    async read(ctx, id) { const { page, site } = await read(ctx, id); return view(ctx, page, site); },
    async versions(ctx, id) { const { page, site } = await read(ctx, id); return versionRows(ctx.orgId, (await (await service()).listSitePageVersions(ctx.orgId, cleanText(site.id), id)).map(asObject), Number(page.published_version || 0)); },
    async change(ctx, id, change, input) {
      const { page, site } = await read(ctx, id), web = await service(), siteId = cleanText(site.id), revision = Number(page.revision || 0);
      if (change === "rename") return view(ctx, await web.patchSitePage(ctx.orgId, siteId, id, { title: needs(input.name, "the new name"), expected_revision: revision }, ctx) as JsonObject, site);
      if (change === "discard_draft") return view(ctx, await web.discardSitePageDraft(ctx.orgId, siteId, id, revision, ctx) as JsonObject, site);
      if (change === "restore_version") return view(ctx, await web.restoreSitePageVersion(ctx.orgId, siteId, id, Number(needs(input.version, "which version (studio.records.versions)")), revision, ctx) as JsonObject, site);
      if (change === "delete") { const gone = await view(ctx, page, site); await web.deleteSitePage(ctx.orgId, siteId, id, ctx); return gone; }
      if ((cleanText(page.role) || "page") !== "page") cannot("The header and the footer are one each, so they cannot be copied.");
      const { FMDocModel } = await import("./schemas.js"), definition = FMDocModel.deepClone(asObject(asObject(page.draft).definition)) as JsonObject;
      definition.root = FMDocModel.reassignIds(definition.root);
      const made = await web.createSitePage(ctx.orgId, siteId, { title: cleanText(input.name) || copyName(cleanText(page.title)) }, ctx) as JsonObject;
      return view(ctx, await web.saveSitePageDraft(ctx.orgId, siteId, cleanText(made.id), definition, Number(made.revision || 0), ctx) as JsonObject, site);
    }
  };
}

const forms: Adapter = (() => {
  const service = () => import("../forms/service.js");
  const view = (row: JsonObject): StudioRecord => ({ kind: "form", id: cleanText(row.id), name: cleanText(row.name), status: "active", tags: [], has_draft: row.has_unpublished_changes === true, updated_at: cleanText(row.updated_at) });
  return {
    changes: ["rename", "duplicate", "delete"],
    access: async (ctx) => { if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required to change forms."); },
    list: async (ctx, { archived }) => archived ? [] : (await (await service()).listForms(ctx)).map((row) => view(asObject(row))),
    read: async (ctx, id) => view(asObject(await (await service()).getForm(ctx, id))),
    async change(ctx, id, change, input) {
      const { deleteForm, duplicateForm, getForm, updateForm } = await service();
      if (change === "rename") return view(asObject(await updateForm(ctx, id, { name: needs(input.name, "the new name") })));
      if (change === "delete") { const gone = view(asObject(await getForm(ctx, id))); await deleteForm(ctx, id); return gone; }
      const made = asObject(await duplicateForm(ctx, id));
      return view(cleanText(input.name) ? asObject(await updateForm(ctx, cleanText(made.id), { name: cleanText(input.name) })) : made);
    }
  };
})();

/** Reusable texts and emails (Settings › Communications), per branch. */
const messages: Adapter = (() => {
  const service = () => import("../comms/storage.js"), branch = (ctx: PlatformAuthContext) => ctx.branchId || "default";
  const view = (row: JsonObject): StudioRecord => ({ kind: "message", id: cleanText(row.id), name: cleanText(row.name), status: row.active === false ? "archived" : "active", tags: [], has_draft: false, in: cleanText(row.channel) === "email" ? "email" : "text", updated_at: cleanText(row.updated_at) });
  return {
    changes: ["rename", "duplicate", "archive", "restore", "delete"],
    access: async (ctx) => { if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required to change message templates."); },
    list: async (ctx, { archived }) => (await (await service()).listCommsTemplates(ctx.orgId, branch(ctx), { active: !archived })).map((row) => view(asObject(row))),
    read: async (ctx, id) => view(asObject(await (await service()).readCommsTemplate(ctx.orgId, branch(ctx), id))),
    async change(ctx, id, change, input) {
      const comms = await service(), row = asObject(await comms.readCommsTemplate(ctx.orgId, branch(ctx), id)), patch = async (body: JsonObject) => view(asObject(await comms.updateCommsTemplate(ctx.orgId, branch(ctx), id, body)));
      if (change === "rename") return patch({ name: needs(input.name, "the new name").slice(0, 120) });
      if (change === "archive" || change === "restore") return patch({ active: change === "restore" });
      if (change === "delete") { await comms.deleteCommsTemplate(ctx.orgId, branch(ctx), id); return view(row); }
      return view(asObject(await comms.createCommsTemplate(ctx.orgId, branch(ctx), { name: (cleanText(input.name) || copyName(cleanText(row.name))).slice(0, 120), channel: row.channel, category: row.category, subject: row.subject, body: row.body, variables: row.variables, active: row.active !== false })));
    }
  };
})();

const ADAPTERS: Record<StudioRecordKind, Adapter> = {
  document_template: templates("document_template"), marketing_design: templates("marketing_design"), document: documents, folder_document: folderItems("folder_document"), marketing_piece: folderItems("marketing_piece"),
  presentation: presentations, theme: themes, website_page: pages("website_page"), portal_page: pages("portal_page"), form: forms, workflow: workflows("workflow"), call_script: workflows("call_script"), staff_workflow: staffWorkflows, message: messages
};

/** What each kind can have done to it. */
export const studioRecordChanges = Object.fromEntries(STUDIO_RECORD_KINDS.map((kind) => [kind, ADAPTERS[kind].changes])) as Record<StudioRecordKind, readonly StudioRecordChange[]>;

async function adapterFor(ctx: PlatformAuthContext, kind: string) {
  const adapter = ADAPTERS[kind as StudioRecordKind];
  if (!adapter) throw badRequest("studio_record_kind", `Kind is one of ${STUDIO_RECORD_KINDS.join(", ")}.`);
  await adapter.access(ctx);
  return adapter;
}
export async function listStudioRecords(ctx: PlatformAuthContext, kind: string, options: { archived?: boolean; project_id?: string } = {}) {
  return (await adapterFor(ctx, kind)).list(ctx, { archived: options.archived === true, ...(options.project_id ? { project_id: options.project_id } : {}) });
}
export async function studioRecordVersions(ctx: PlatformAuthContext, kind: string, id: string) {
  const adapter = await adapterFor(ctx, kind);
  if (!adapter.versions) throw badRequest("studio_record_no_versions", "This kind of record keeps no earlier versions.");
  return { record: await adapter.read(ctx, id), versions: await adapter.versions(ctx, id) };
}
export async function changeStudioRecord(ctx: PlatformAuthContext, kind: string, id: string, change: string, input: StudioRecordInput = {}) {
  const adapter = await adapterFor(ctx, kind);
  if (!adapter.changes.includes(change as StudioRecordChange)) throw badRequest("studio_record_change", `This can have ${adapter.changes.join(", ")} done to it, not ${change || "that"}.`);
  const was = await adapter.read(ctx, id);
  return { change, was, record: await adapter.change(ctx, id, change as StudioRecordChange, input) };
}
