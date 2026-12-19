// The document templates the template widgets (documents.template_editor, documents.template_document,
// documents.template_panel) are authorized against: each template's id, name, kind, status and whether it has
// unpublished changes. A widget then reads its template through the templates API (documents/template-drafts.ts),
// which checks again.

import { cleanText } from "../agents/util.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { ensureDefaultDocumentAssets } from "./library-copies.js";
import { listDocumentTemplates } from "./storage.js";
import { templateRow } from "./template-drafts.js";

let registered = false;
export function registerDocumentTemplatesPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "document-templates", version: "1", apps: ["documents"], exports: {
    catalog: {
      description: "Document templates: each template's id, name, kind of document, status and whether it has unpublished changes.",
      schemaVersion: "1",
      schema: { type: "object", required: ["templates"], additionalProperties: false, properties: { templates: { type: "array", items: { type: "object", required: ["id", "name", "document_type", "status"], additionalProperties: false, properties: { id: { type: "string" }, name: { type: "string" }, document_type: { type: "string" }, status: { type: "string" }, has_draft: { type: "boolean" } } } } } },
      access: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: [DOCUMENT_CAPABILITIES.studio] },
      read: async (ctx) => {
        await ensureDefaultDocumentAssets(ctx.organizationId);
        const templates = (await listDocumentTemplates(ctx.organizationId)).filter((template) => cleanText(template.status) !== "archived").map((template) => ({ id: cleanText(template.id), name: cleanText(template.name) || cleanText(template.id), document_type: cleanText(template.document_type) || "generic", status: cleanText(template.status) || "draft", has_draft: templateRow(template).has_draft === true }));
        return { value: { templates }, revision: templates.map((template) => `${template.id}:${template.name}:${template.status}:${template.has_draft}`).join("|") };
      }
    }
  } });
}
