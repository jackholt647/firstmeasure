import type { FastifyPluginAsync } from "fastify";
import { ZodError } from "zod";

import { PlatformError, badRequest, notFound } from "../platform/errors.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { DOCUMENT_FONTS } from "../documents/api.js";
import {
  createPageSchema,
  createSiteSchema,
  discardDraftSchema,
  patchPageSchema,
  patchSiteSchema,
  publishPageSchema,
  resolvePageSchema,
  restorePageSchema,
  saveDraftSchema
} from "./schemas.js";
import {
  archiveSite,
  createPublicSite,
  createSitePage,
  deleteSitePage,
  discardSitePageDraft,
  ensureDefaultWebsites,
  findPortalAccessByUuid,
  listPortalPages,
  listSitePageVersions,
  pageHasUnpublishedChanges,
  patchSite,
  patchSitePage,
  portalPagesEnabled,
  portalRenderContext,
  publicSiteManifest,
  publicSitePagePayload,
  publicHostResolution,
  publishSitePage,
  readSitePageVersion,
  registerWebsiteWidgetResolvers,
  resolveDraftPagePayload,
  resolvePublishedPagePayload,
  resolveSitePage,
  restoreSitePageVersion,
  saveSitePageDraft,
  siteDetail,
  siteListing
} from "./service.js";
import { listSitePages, readPage, readSite } from "./storage.js";
import { siteWidgets } from "./widget-catalog.js";

registerWebsiteWidgetResolvers();

const READ_AUTH = { permission: "view_projects|manage_company_settings", capability: "apps.web_editor" } as const;
const WRITE_AUTH = { csrf: true, permission: "manage_company_settings", capability: "apps.web_editor" } as const;

export const registerWebsitesApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400);
      return reply.send({ ok: false, error: "validation_error", issues: error.issues });
    }
    if (error instanceof PlatformError) {
      reply.code(error.statusCode);
      return reply.send({
        ok: false,
        error: error.code,
        message: error.message,
        details: error.details ?? null
      });
    }
    if (typeof (error as { statusCode?: unknown }).statusCode === "number") {
      reply.code(Number((error as { statusCode: number }).statusCode));
      return reply.send({
        ok: false,
        error: String((error as { code?: unknown }).code ?? "request_error"),
        message: String((error as { message?: unknown }).message ?? "The request could not be processed.")
      });
    }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });

  app.get("/", async () => ({
    ok: true,
    api: "websites",
    message: "websites API is mounted",
    endpoints: {
      sites: "/organizations/:orgId/sites",
      site: "/organizations/:orgId/sites/:siteId",
      catalog: "/organizations/:orgId/sites/:siteId/catalog",
      pages: "/organizations/:orgId/sites/:siteId/pages",
      publicManifest: "/public/site/:siteKey/manifest",
      publicPage: "/public/site/:siteKey/page/:slugOrRole",
      publicHost: "/public/host/:hostname/resolve",
      portalPages: "/public/portal/:portalUuid/pages"
    }
  }));

  // -------------------------------------------------------------------------
  // Sites
  // -------------------------------------------------------------------------

  app.get("/organizations/:orgId/sites", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    await ensureDefaultWebsites(orgId, ctx);
    const sites = await siteListing(orgId);
    return { ok: true, sites, count: sites.length };
  });

  app.post("/organizations/:orgId/sites", async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = createSiteSchema.parse(request.body ?? {});
    const site = await createPublicSite(orgId, body.name, ctx);
    reply.code(201);
    return { ok: true, site };
  });

  app.get("/organizations/:orgId/sites/:siteId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    await ensureDefaultWebsites(orgId, ctx);
    const detail = await siteDetail(orgId, getParam(request.params, "siteId"));
    // The portal's own name and branding, so Templates › Portal pictures the portal as customers see it.
    const portalBrand = cleanText(asObject(detail.site).site_kind) === "customer_portal"
      ? await import(("../platform/api.js") as string)
        .then((platform: { customerPortalOrgBrand?: (orgId: string) => Promise<unknown> }) => platform.customerPortalOrgBrand?.(orgId) ?? null)
        .catch(() => null)
      : null;
    return { ok: true, site: detail.site, pages: detail.pages, system_pages: detail.system_pages, ...(portalBrand ? { portal_brand: portalBrand } : {}) };
  });

  app.patch("/organizations/:orgId/sites/:siteId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = patchSiteSchema.parse(request.body ?? {});
    const site = await patchSite(orgId, getParam(request.params, "siteId"), body, ctx);
    return { ok: true, site };
  });

  app.delete("/organizations/:orgId/sites/:siteId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const site = await archiveSite(orgId, getParam(request.params, "siteId"), ctx);
    return { ok: true, site };
  });

  /** Editor palette: web widgets (per-org options baked in) + curated doc widgets + fonts + lead forms. */
  app.get("/organizations/:orgId/sites/:siteId/catalog", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    const site = await readSite(orgId, getParam(request.params, "siteId"));
    const { capabilities, widgets, lead_forms: leadForms } = await siteWidgets(orgId, site);
    return {
      ok: true,
      capabilities,
      widgets,
      fonts: DOCUMENT_FONTS,
      lead_forms: leadForms
    };
  });

  // -------------------------------------------------------------------------
  // Pages
  // -------------------------------------------------------------------------

  app.post("/organizations/:orgId/sites/:siteId/pages", async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = createPageSchema.parse(request.body ?? {});
    const page = await createSitePage(orgId, getParam(request.params, "siteId"), body, ctx);
    reply.code(201);
    return { ok: true, page };
  });

  app.get("/organizations/:orgId/sites/:siteId/pages/:pageId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    const site = await readSite(orgId, getParam(request.params, "siteId"));
    const page = await readPage(orgId, getParam(request.params, "pageId"));
    if (String(page.website_id || "") !== String(site.id || "")) {
      throw notFound("website_page_not_found", "The requested website page was not found.");
    }
    return { ok: true, page: { ...page, has_unpublished_changes: await pageHasUnpublishedChanges(orgId, page) } };
  });

  app.patch("/organizations/:orgId/sites/:siteId/pages/:pageId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = patchPageSchema.parse(request.body ?? {});
    const page = await patchSitePage(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"), body, ctx);
    return { ok: true, page };
  });

  app.delete("/organizations/:orgId/sites/:siteId/pages/:pageId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const page = await deleteSitePage(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"), ctx);
    return { ok: true, page };
  });

  app.put("/organizations/:orgId/sites/:siteId/pages/:pageId/draft", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = saveDraftSchema.parse(request.body ?? {});
    const page = await saveSitePageDraft(
      orgId,
      getParam(request.params, "siteId"),
      getParam(request.params, "pageId"),
      body.definition as Record<string, unknown>,
      Number(body.expected_revision || 0),
      ctx
    );
    return { ok: true, page };
  });

  app.post("/organizations/:orgId/sites/:siteId/pages/:pageId/publish", async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = publishPageSchema.parse(request.body ?? {});
    const page = await publishSitePage(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"), Number(body.expected_revision || 0), ctx);
    reply.code(201);
    return { ok: true, page };
  });

  app.post("/organizations/:orgId/sites/:siteId/pages/:pageId/discard-draft", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = discardDraftSchema.parse(request.body ?? {});
    const page = await discardSitePageDraft(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"), Number(body.expected_revision || 0), ctx);
    return { ok: true, page };
  });

  app.post("/organizations/:orgId/sites/:siteId/pages/:pageId/restore", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = restorePageSchema.parse(request.body ?? {});
    const page = await restoreSitePageVersion(
      orgId,
      getParam(request.params, "siteId"),
      getParam(request.params, "pageId"),
      Number(body.version),
      Number(body.expected_revision || 0),
      ctx
    );
    return { ok: true, page };
  });

  app.get("/organizations/:orgId/sites/:siteId/pages/:pageId/versions", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    const versions = await listSitePageVersions(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"));
    return { ok: true, versions, count: versions.length };
  });

  app.get("/organizations/:orgId/sites/:siteId/pages/:pageId/versions/:version", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, ...READ_AUTH });
    const versionNumber = Number(getParam(request.params, "version"));
    if (!Number.isFinite(versionNumber) || versionNumber <= 0) {
      throw badRequest("invalid_version", "Version must be a positive integer.");
    }
    const version = await readSitePageVersion(orgId, getParam(request.params, "siteId"), getParam(request.params, "pageId"), versionNumber);
    return { ok: true, version };
  });

  /** Live resolution for the editor/preview. */
  app.post("/organizations/:orgId/sites/:siteId/pages/:pageId/resolve", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, ...WRITE_AUTH });
    const body = resolvePageSchema.parse(request.body ?? {});
    const site = await readSite(orgId, getParam(request.params, "siteId"));
    const page = await readPage(orgId, getParam(request.params, "pageId"));
    if (String(page.website_id || "") !== String(site.id || "")) {
      throw notFound("website_page_not_found", "The requested website page was not found.");
    }
    const resolved = await resolveSitePage(orgId, site, page, body.source === "published" ? "published" : "draft");
    return {
      ok: true,
      definition: resolved.definition,
      widget_data: resolved.widget_data,
      theme_vars: resolved.theme_vars,
      site_context: resolved.site_context
    };
  });

  // -------------------------------------------------------------------------
  // Public (no auth) — site_key routes
  // -------------------------------------------------------------------------

  app.get("/public/host/:hostname/resolve", async (request) => {
    return { ok: true, ...(await publicHostResolution(getParam(request.params, "hostname"))) };
  });

  app.get("/public/site/:siteKey/manifest", async (request) => {
    const manifest = await publicSiteManifest(getParam(request.params, "siteKey"));
    return { ok: true, ...manifest };
  });

  app.get("/public/site/:siteKey/page/:slugOrRole", async (request) => {
    const payload = await publicSitePagePayload(getParam(request.params, "siteKey"), getParam(request.params, "slugOrRole"));
    return { ok: true, ...payload };
  });

  // -------------------------------------------------------------------------
  // Public (no auth) — customer-portal injection. Accepts both live
  // public_uuid and staff preview_uuid; gated on web_editor.portal_pages.
  // -------------------------------------------------------------------------

  app.get("/public/portal/:portalUuid/pages", async (request) => {
    const access = await findPortalAccessByUuid(getParam(request.params, "portalUuid"));
    if (!access) throw notFound("portal_not_found", "The requested customer portal could not be found.");
    if (access.preview) {
      await requirePlatformAuth(request, { orgId: access.orgId });
    }
    if (!(await portalPagesEnabled(access.orgId))) {
      throw notFound("portal_pages_disabled", "Portal pages are not enabled for this organization.");
    }
    const { facts } = await portalRenderContext(access);
    const listing = await listPortalPages(access.orgId, facts);
    return { ok: true, site_key: listing?.site_key || null, pages: listing?.pages || [] };
  });

  app.get("/public/portal/:portalUuid/pages/:pageId", async (request) => {
    const access = await findPortalAccessByUuid(getParam(request.params, "portalUuid"));
    if (!access) throw notFound("portal_not_found", "The requested customer portal could not be found.");
    if (access.preview) {
      await requirePlatformAuth(request, { orgId: access.orgId });
    }
    if (!(await portalPagesEnabled(access.orgId))) {
      throw notFound("portal_pages_disabled", "Portal pages are not enabled for this organization.");
    }
    const pageId = getParam(request.params, "pageId");
    const query = asObject(request.query);
    const { portalContext, facts } = await portalRenderContext(access);
    // Draft source is a staff preview affordance: only reachable through the
    // unguessable preview_uuid, never the live public_uuid. Audience is NOT
    // re-checked here — staff previewing their own targeted page must see it.
    if (access.preview && String(query.source || "") === "draft") {
      const payload = await resolveDraftPagePayload(access.orgId, pageId, portalContext);
      return { ok: true, source: "draft", ...payload };
    }
    const payload = await resolvePublishedPagePayload(access.orgId, pageId, portalContext, facts);
    return { ok: true, source: "published", ...payload };
  });
};

// ---------------------------------------------------------------------------
// Helpers (documents/api.ts conventions)
// ---------------------------------------------------------------------------

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function getParam(params: unknown, key: string) {
  return cleanText(asObject(params)[key]);
}
