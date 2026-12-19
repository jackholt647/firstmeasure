// Choosing what a thumbnail shows, for the shared assistant: a template's or folder document's page, a workflow's step.
// A theme's is part of document_theme_change. Thumbnails keep up with their item by themselves (documents/thumbnails.ts).

import type { AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { forbidden } from "../platform/errors.js";
import { listDocumentFolderItems, listDocumentFolders, listDocumentWorkflows } from "./storage.js";
import { findTemplates } from "./template-drafts.js";
import { setThumbnail, type ThumbnailKind } from "./thumbnails.js";

const KINDS: Record<string, ThumbnailKind> = { template: "template", workflow: "workflow", folder_document: "item" };

async function rowsNamed(orgId: string, kind: ThumbnailKind, wanted: string): Promise<JsonObject[]> {
  if (kind === "template") return await findTemplates(orgId, wanted);
  const rows = kind === "workflow" ? (await listDocumentWorkflows(orgId)).filter((row) => cleanText(row.status) !== "archived")
    : (await Promise.all((await listDocumentFolders(orgId)).map((folder) => listDocumentFolderItems(orgId, cleanText(folder.id))))).flat();
  const named = rows.filter((row) => cleanText(row.id) === wanted);
  return named.length ? named : rows.filter((row) => cleanText(row.name).toLowerCase() === wanted.toLowerCase());
}

export const documentThumbnailTools: AgentTool[] = [{
  name: "document_thumbnail_set",
  description: "Choose what the picture of a document template, a document workflow or a document in a Template Studio folder (Marketing) shows in its list: which page (page, 1-based; the first by default) or, for a workflow, which step (step, its id or title), or draw it again now (redraw:true). Pictures follow every change by themselves, so use this only when someone asks for another page or step, or says a picture is out of date. Nothing in the template or workflow is changed. A theme's picture is document_theme_change's thumbnail.",
  parameters: {
    type: "object",
    properties: { kind: { type: "string", enum: Object.keys(KINDS) }, name: { type: "string", description: "Its id or name." }, page: { type: "integer", minimum: 1 }, step: { type: "string" }, redraw: { type: "boolean" } },
    required: ["kind", "name"], additionalProperties: false
  },
  permission: "manage_company_settings",
  gate: (run) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const,
  async execute(run, args) {
    try {
      if (!run.ctx) throw forbidden("thumbnail_user", "A signed-in user is required to choose a thumbnail.");
      const kind = KINDS[cleanText(args.kind)], wanted = cleanText(args.name);
      if (!kind) return toolError("kind must be template, workflow or folder_document.");
      const found = await rowsNamed(run.orgId, kind, wanted);
      if (found.length !== 1) return toolError(found.length ? `More than one matches "${wanted}": ${found.slice(0, 8).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}.` : `There is no ${cleanText(args.kind).replace("_", " ")} "${wanted}".`);
      const id = cleanText(asObject(found[0]).id);
      const { drawn, ...shows } = await setThumbnail(run.ctx, kind, id, { page: Number(args.page) || undefined, step: cleanText(args.step) || undefined, redraw: args.redraw === true });
      return { ok: true, id, shows, drawn, ...(drawn ? {} : { note: "There is nothing to draw: it has no pages or steps yet, or it is an uploaded file." }) };
    } catch (error) {
      return toolError(errorMessage(error));
    }
  }
}];
