// The template editor's widget routes (docs/architecture/document-widgets.md): drawings from samples, the widgets a
// template can use, and how the price book makes lines. Reading needs the Template Studio; nothing here changes a
// document. Building and publishing an organization's widget is the assistant's (documents/widget-assistant.ts).

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hasPermission, requirePlatformAuth } from "../../platform/auth.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import type { JsonObject } from "../../platform/storage.js";
import { documentScopeEntities, organizationBranding, organizationLogoUrl } from "../service.js";
import { PRICEBOOK_SETTINGS_WRITE_PERMISSION } from "../../pricebook/settings.js";
import { previewWidgets, priceBookLines, widgetCatalogEntries } from "./samples.js";

const record = z.record(z.unknown());
const previewsSchema = z.object({ items: z.array(z.object({
  key: z.string().min(1).max(200), ref: z.string().regex(/^(fm|org)\.[A-Za-z0-9_-]{1,120}@\d{1,5}$/),
  sample: z.string().max(60).optional(), controls: record.optional(), config: record.optional(), inputs: record.optional()
}).strict()).min(1).max(240) }).strict();
const linesSchema = z.object({ piece: z.string().max(80).optional(), measurements: z.record(z.union([z.number().min(0).max(1e7), z.string().max(20), z.null()])).optional() }).strict();

export function registerDocumentWidgetRoutes(app: FastifyInstance) {
  const orgOf = (params: unknown) => String((params as { orgId?: string }).orgId || "");
  app.get("/organizations/:orgId/widgets", async (request) => {
    const orgId = orgOf(request.params);
    await requirePlatformAuth(request, { orgId, permission: "view_projects", allowScopedPermission: true });
    const [widgets, entities, branding] = await Promise.all([widgetCatalogEntries(orgId), documentScopeEntities(orgId, {}, {}), organizationBranding(orgId, "default")]);
    const org = entities.org as JsonObject;
    // The Financing block in the editor shows the company's own financing, or that it is off (GP-725).
    const { financingEditorPreview } = await import("../../financing/service.js");
    const [logoUrl, financing] = await Promise.all([organizationLogoUrl(orgId, branding, org, false), financingEditorPreview(orgId, String(org.name ?? "")).catch(() => null)]);
    return { ok: true, widgets, organization: { name: org.name, logo_url: logoUrl, ...(financing ? { financing } : {}) } };
  });
  app.post("/organizations/:orgId/widgets/previews", async (request) => {
    const orgId = orgOf(request.params);
    await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings", capability: DOCUMENT_CAPABILITIES.studio });
    return { ok: true, ...await previewWidgets(orgId, previewsSchema.parse(request.body ?? {}).items) };
  });
  app.post("/organizations/:orgId/widgets/price-book-lines", async (request) => {
    const orgId = orgOf(request.params);
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings", capability: DOCUMENT_CAPABILITIES.studio });
    // Anyone who sees the rules may read them; only whoever may save the price book is offered the way to change one.
    return { ok: true, can_edit: hasPermission(ctx, PRICEBOOK_SETTINGS_WRITE_PERMISSION), ...await priceBookLines(orgId, linesSchema.parse(request.body ?? {})) };
  });
}
