import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { readGlobal, readOrganization } from "../platform/storage.js";
import { financingAvailable, financingOfferRedirect } from "./service.js";
import { FINANCING_PAGE_CSP, renderFinancingPage, type FinancingPageCompany } from "./page.js";

/**
 * `/v1/financing` (docs/architecture/financing.md). Public on purpose: homeowners open the page from a printed QR code,
 * an email or the customer portal without signing in. It shows only what the company would print on a proposal (its
 * name and logo) and the library's offers; the project reference is signed and opens nothing.
 */
const ID = /^[A-Za-z0-9_-]{1,120}$/;
const clean = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const NOT_FOUND = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Financing</title><style>body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f4f5f7;color:#1d2433;display:grid;place-items:center;min-height:100vh}main{background:#fff;border:1px solid #e3e6eb;border-radius:16px;padding:28px;max-width:420px;margin:20px}h1{font-size:20px;margin:0 0 8px}p{margin:0;color:#5d6676}</style></head><body><main><h1>Financing isn't available here</h1><p>This company doesn't offer financing options online right now. Contact them for payment options.</p></main></body></html>`;

function notAvailable(reply: FastifyReply) {
  return reply.code(404).header("Content-Security-Policy", FINANCING_PAGE_CSP).header("X-Robots-Tag", "noindex").header("Cache-Control", "no-store")
    .type("text/html; charset=utf-8").send(NOT_FOUND);
}

async function financingCompany(orgId: string): Promise<FinancingPageCompany> {
  const [organization, global] = await Promise.all([
    readOrganization(orgId).then(asObject).catch(() => ({} as Record<string, unknown>)),
    readGlobal(orgId).then(asObject).catch(() => ({} as Record<string, unknown>))
  ]);
  const name = clean(organization.name) || clean(asObject(global.data).name);
  try {
    const { organizationBranding, organizationLogoUrl } = await import("../documents/service.js");
    const branding = await organizationBranding(orgId);
    const colors = asObject(branding.colors);
    const logoUrl = await organizationLogoUrl(orgId, branding, organization as never, false).catch(() => "");
    return { name, logoUrl, accent: clean(colors.primary || colors.accent || branding.primary || branding.accent) };
  } catch {
    return { name };
  }
}

export const registerFinancingApi: FastifyPluginAsync = async (app) => {
  app.get("/:orgId", { config: { access: { public: "financing page: shows only the company's public name and logo and the offers; the project reference is signed" } } }, async (request, reply) => {
    const orgId = clean((request.params as Record<string, unknown>).orgId);
    if (!ID.test(orgId) || !(await financingAvailable(orgId))) return notAvailable(reply);
    const query = asObject(request.query);
    const html = renderFinancingPage(orgId, await financingCompany(orgId), { from: query.from, ref: query.ref });
    if (!html) return notAvailable(reply);
    return reply.header("Content-Security-Policy", FINANCING_PAGE_CSP).header("X-Robots-Tag", "noindex").header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer").type("text/html; charset=utf-8").send(html);
  });

  // An offer's button: the homeowner chose it on the page; the redirect only adds the tracking parameters.
  app.get("/:orgId/go/:offerId", { config: { access: { public: "financing offer link: redirects to a library offer's own link; the project reference is signed" } } }, async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    const orgId = clean(params.orgId);
    if (!ID.test(orgId)) return notAvailable(reply);
    const query = asObject(request.query);
    const target = await financingOfferRedirect(orgId, clean(params.offerId), { from: query.from, ref: query.ref });
    if (!target) return notAvailable(reply);
    return reply.header("Referrer-Policy", "no-referrer").header("Cache-Control", "no-store").redirect(target, 302);
  });
};
