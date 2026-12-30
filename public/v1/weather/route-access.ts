/**
 * Who may call each `/v1/weather` route (docs/architecture/request-security.md#route-access-declarations).
 *
 * Building a report or pulling NOAA data is work and money: staff, or our own service code (a customer orders a report
 * through `/v1/firstmeasure/projects/:id/weather/order`, which builds it in process). A finished report opens for the
 * company whose project it belongs to (`authorizeWeatherReport` in api.ts). Storms and the forecast are read by a signed-in
 * person of the organization in the path, with its flag on (storms_api.ts).
 */
import { registerRouteAccessTable, type RouteAccess } from "../platform/security/route-access.js";

const P = "/v1/weather";
const staff: RouteAccess = { staff: "any" };
const person: RouteAccess = "customer";

const entries: Record<string, RouteAccess> = {
  "GET /": staff,
  "GET /ping": { public: "liveness check; says nothing about the data" },
  "GET /sources": staff,
  "POST /data/pull": staff,
  "POST /reports": staff,
  "POST /reports/history": staff,
  "POST /reports/reviewed": staff,
  "POST /reports/complex": staff,
  "POST /reports/comprehensive": staff,
  "GET /reports/:id": "customer_or_staff",
  "GET /reports/:id/pdf": "customer_or_staff",
  "GET /organizations/:orgId/storms": person,
  "GET /organizations/:orgId/storms/tiles": person,
  "GET /organizations/:orgId/storms/outline": person,
  "GET /organizations/:orgId/storms/reports": person,
  "POST /organizations/:orgId/storms/history": person,
  "POST /organizations/:orgId/forecast": person
};

registerRouteAccessTable(Object.fromEntries(Object.entries(entries).map(([route, access]) => {
  const [method, url] = route.split(" ");
  return [`${method} ${P}${url === "/" ? "" : url}`, access];
})));
