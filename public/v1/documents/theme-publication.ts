// The document themes the theme widgets (documents.theme_editor, documents.theme_preview, documents.theme_settings)
// are authorized against: each theme's id, name, status and whether it has unpublished changes. A widget then reads
// its theme through the themes API (documents/theme-drafts.ts), which checks again.

import { asObject, cleanText } from "../agents/util.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { ensureDefaultDocumentAssets } from "./library-copies.js";
import { listDocumentThemes } from "./storage.js";

let registered = false;
export function registerDocumentThemesPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "document-themes", version: "1", apps: ["documents"], exports: {
    catalog: {
      description: "Document themes: each theme's id, name, status and whether it has unpublished changes.",
      schemaVersion: "1",
      schema: { type: "object", required: ["themes"], additionalProperties: false, properties: { themes: { type: "array", items: { type: "object", required: ["id", "name", "status"], additionalProperties: false, properties: { id: { type: "string" }, name: { type: "string" }, status: { type: "string" }, has_draft: { type: "boolean" } } } } } },
      access: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: [DOCUMENT_CAPABILITIES.themeAuthoring] },
      read: async (ctx) => {
        await ensureDefaultDocumentAssets(ctx.organizationId);
        const themes = (await listDocumentThemes(ctx.organizationId)).map((theme) => ({ id: cleanText(theme.id), name: cleanText(theme.name) || cleanText(theme.id), status: cleanText(theme.status) || "draft", has_draft: Object.keys(asObject(asObject(theme.draft).definition)).length > 0 }));
        return { value: { themes }, revision: themes.map((theme) => `${theme.id}:${theme.status}:${theme.has_draft}`).join("|") };
      }
    }
  } });
}
