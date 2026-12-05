import type { FastifyRequest } from "fastify";

/**
 * GET routes that never price anything or show a price: the reads a page makes
 * at boot and while it polls. The pricing hook (firstmeasure/pricing_config.ts)
 * and the commerce hook (commerce/profile.ts) skip their reads on these routes.
 * Their handlers, and the auth build before them, call none of the pricing or
 * commercial accessors (currentExpeditePricing, currentProfile, reportPrice,
 * customerCommercialView and the rest), so the answers are the same.
 * tests/postgres-request-usage.test.ts compares each answer with and without
 * the skip for a domestic and an international organization. Add a route only
 * after checking that the same holds for it.
 */
const PRICE_FREE_GET_ROUTES = new Set([
  "/v1/platform/me",
  "/v1/platform/me/preferences",
  "/v1/platform/me/localization",
  "/v1/platform/organizations/:orgId/capabilities",
  "/v1/platform/organizations/:orgId/app-flags",
  "/v1/platform/organizations/:orgId/app-groups",
  "/v1/platform/organizations/:orgId/attention",
  "/v1/platform/organizations/:orgId/notifications"
]);

let skipping = true;
/** Tests turn the skip off to compare answers. */
export function setPriceFreeRouteSkipping(value: boolean) { skipping = value; }

export function isPriceFreeRoute(request: FastifyRequest) {
  return skipping && request.method === "GET" && PRICE_FREE_GET_ROUTES.has(String(request.routeOptions?.url ?? ""));
}
