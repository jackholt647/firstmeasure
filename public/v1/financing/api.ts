import { timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { readGlobal, readOrganization } from "../platform/storage.js";
import { env } from "../src/config/env.js";
import { queueImpactNotice, startImpactInbox } from "./notices.js";
import { chooseFinancingOffer, financingAvailable, financingOffers, financingPagePath, verifyFinancingProjectRef } from "./service.js";
import { FINANCING_PAGE_CSP, renderFinancingHandoff, renderFinancingPage, type FinancingPageCompany } from "./page.js";

/**
 * `/v1/financing` (docs/architecture/financing.md). Public on purpose: homeowners open the page from a printed QR code,
 * an email or the customer portal without signing in. It shows only what the company would print on a proposal (its
 * name and logo) and the library's offers; the project reference is signed and opens nothing. A lender's link is given
 * only for a choice made on the page (the form's POST), so no link of ours opens one by itself.
 *
 * `/notices/impact` takes what the lenders' network reports (notices.ts); `/simulate` is the development simulator.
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

/** The secret Impact sends in a header, compared without telling how much of it was right. */
export const IMPACT_NOTICE_HEADER = "x-impact-notice-secret";
function impactNoticeAllowed(request: FastifyRequest) {
  const given = Buffer.from(clean(request.headers[IMPACT_NOTICE_HEADER])), expected = Buffer.from(clean(env.impactNoticeSecret));
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

export const registerFinancingApi: FastifyPluginAsync = async (app) => {
  app.get("/:orgId", { config: { access: { public: "financing page: shows only the company's public name and logo and the offers; the project reference is signed" } } }, async (request, reply) => {
    const orgId = clean((request.params as Record<string, unknown>).orgId);
    if (!ID.test(orgId) || !(await financingAvailable(orgId))) return notAvailable(reply);
    const query = asObject(request.query);
    const html = renderFinancingPage(orgId, await financingCompany(orgId), { from: query.from, ref: query.ref, offer: query.offer });
    if (!html) return notAvailable(reply);
    // `same-origin`, not `no-referrer`: with that a browser sends the page's own form with `Origin: null`, which is refused
    // for anyone signed in to FirstMate. Nothing is told to another site either way.
    return reply.header("Content-Security-Policy", FINANCING_PAGE_CSP).header("X-Robots-Tag", "noindex").header("Cache-Control", "no-store")
      .header("Referrer-Policy", "same-origin").type("text/html; charset=utf-8").send(html);
  });

  // An offer's address opened as a link (or the page after it reloaded): back to our page, showing that offer.
  app.get("/:orgId/go/:offerId", { config: { access: { public: "financing offer link: returns to the company's financing page, showing that offer" } } }, async (request, reply) => {
    const params = request.params as Record<string, unknown>, orgId = clean(params.orgId), query = asObject(request.query);
    const offer = financingOffers().find((candidate) => candidate.id === clean(params.offerId));
    if (!ID.test(orgId) || !offer || !(await financingAvailable(orgId))) return notAvailable(reply);
    const ref = verifyFinancingProjectRef(orgId, query.ref) ? clean(query.ref) : "";
    return reply.header("Cache-Control", "no-store").redirect(financingPagePath(orgId, clean(query.from), ref, offer.id), 302);
  });

  // An offer's button. With `tell` from a project's own page the company may be told how the loan goes; without it the
  // click carries only whose page it was, and nothing is kept.
  app.post("/:orgId/go/:offerId", { bodyLimit: 8 * 1024, config: { access: { public: "financing offer choice: moves on to a library offer's own link; keeps the homeowner's agreement only for a signed project reference" } } }, async (request, reply) => {
    const params = request.params as Record<string, unknown>, orgId = clean(params.orgId), body = asObject(request.body);
    if (!ID.test(orgId) || !(await financingAvailable(orgId))) return notAvailable(reply);
    const company = await financingCompany(orgId);
    const chosen = await chooseFinancingOffer(orgId, clean(params.offerId), { placement: body.placement, ref: body.p, tell: clean(body.tell) === "1", company: company.name });
    if (!chosen) return notAvailable(reply);
    return reply.header("Content-Security-Policy", FINANCING_PAGE_CSP).header("X-Robots-Tag", "noindex").header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer").type("text/html; charset=utf-8").send(renderFinancingHandoff({ offer: chosen.offer, company, url: chosen.url }));
  });

  const notice = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!clean(env.impactNoticeSecret)) return reply.code(404).send({ ok: false, error: "not_found" });
    if (!impactNoticeAllowed(request)) return reply.code(401).send({ ok: false, error: "notice_refused" });
    const result = await queueImpactNotice({ ...asObject(request.query), ...asObject(request.body) });
    return reply.header("Cache-Control", "no-store").send({ ok: true, ...result });
  };
  const access = { public: "Impact's notices are not signed: a shared secret in a header is required, and without one configured the route is not there" };
  app.get("/notices/impact", { config: { access } }, notice);
  app.post("/notices/impact", { bodyLimit: 64 * 1024, config: { access } }, notice);

  startImpactInbox();

  app.post("/simulate", async (request) => {
    const ctx = await requirePlatformAuth(request, { csrf: true });
    const { simulateFinancing } = await import("./simulate.js");
    return { ok: true, ...(await simulateFinancing(ctx, asObject(request.body))) };
  });
};
