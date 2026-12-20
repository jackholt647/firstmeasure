// Choosing what a thumbnail shows, for the shared assistant: a template's or folder document's page. A workflow has an
// icon instead of a picture (documents/workflows/icon.ts, document_workflow_icon_set).
// A theme's is part of document_theme_change. Thumbnails keep up with their item by themselves (documents/thumbnails.ts).

import type { AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { forbidden } from "../platform/errors.js";
import { listDocumentFolderItems, listDocumentFolders } from "./storage.js";
import { findTemplates } from "./template-drafts.js";
import { setThumbnail, type ThumbnailKind } from "./thumbnails.js";

const KINDS: Record<string, ThumbnailKind> = { template: "template", folder_document: "item" };

async function rowsNamed(orgId: string, kind: ThumbnailKind, wanted: string): Promise<JsonObject[]> {
  if (kind === "template") return await findTemplates(orgId, wanted);
  const rows: JsonObject[] = (await Promise.all((await listDocumentFolders(orgId)).map((folder) => listDocumentFolderItems(orgId, cleanText(folder.id))))).flat();
  const named = rows.filter((row) => cleanText(row.id) === wanted);
  return named.length ? named : rows.filter((row) => cleanText(row.name).toLowerCase() === wanted.toLowerCase());
}

export const documentThumbnailTools: AgentTool[] = [{
  name: "document_thumbnail_set",
  description: "Choose what the picture of a document template or a document in a Template Studio folder (Marketing) shows in its list: which page (page, 1-based; the first by default), or draw it again now (redraw:true). Pictures follow every change by themselves, so use this only when someone asks for another page, or says a picture is out of date. Nothing in the template is changed. A theme's picture is document_theme_change's thumbnail; a workflow shows an icon (document_workflow_icon_set).",
  parameters: {
    type: "object",
    properties: { kind: { type: "string", enum: Object.keys(KINDS) }, name: { type: "string", description: "Its id or name." }, page: { type: "integer", minimum: 1 }, redraw: { type: "boolean" } },
    required: ["kind", "name"], additionalProperties: false
  },
  permission: "manage_company_settings",
  gate: (run) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const,
  async execute(run, args) {
    try {
      if (!run.ctx) throw forbidden("thumbnail_user", "A signed-in user is required to choose a thumbnail.");
      const kind = KINDS[cleanText(args.kind)], wanted = cleanText(args.name);
      if (!kind) return toolError(cleanText(args.kind) === "workflow" ? "A workflow has an icon, not a picture: use document_workflow_icon_set." : "kind must be template or folder_document.");
      const found = await rowsNamed(run.orgId, kind, wanted);
      if (found.length !== 1) return toolError(found.length ? `More than one matches "${wanted}": ${found.slice(0, 8).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}.` : `There is no ${cleanText(args.kind).replace("_", " ")} "${wanted}".`);
      const id = cleanText(asObject(found[0]).id);
      const { drawn, ...shows } = await setThumbnail(run.ctx, kind, id, { page: Number(args.page) || undefined, redraw: args.redraw === true });
      return { ok: true, id, shows, drawn, ...(drawn ? {} : { note: "There is nothing to draw: it has no pages yet, or it is an uploaded file." }) };
    } catch (error) {
      return toolError(errorMessage(error));
    }
  }
}];
