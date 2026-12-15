/**
 * `/v1/api`: the FirstMate API (docs/architecture/api-access.md). Connection routes carry their own proof, a
 * connection key, checked by every handler (`requireCaller`); management routes are the signed-in person, and the
 * handler checks the organization, the switch and the permissions; the organization policy is FirstMate staff only.
 */
import { registerRouteAccessTable, type RouteAccess } from "../platform/security/route-access.js";

const connectionKey: RouteAccess = { public: "FirstMate API: the handler requires a live connection key (api-access/keys.ts requireCaller)" };

registerRouteAccessTable({
  "POST /v1/api/mcp": connectionKey,
  "GET /v1/api/mcp": { public: "MCP stream probe: always answers 405, reveals nothing" },
  "DELETE /v1/api/mcp": { public: "MCP session close: always answers 405, reveals nothing" },
  "GET /v1/api/catalog": connectionKey,
  "GET /v1/api/operations/:kind/:id": connectionKey,
  "POST /v1/api/data/read": connectionKey,
  "POST /v1/api/data/list": connectionKey,
  "POST /v1/api/actions/invoke": connectionKey,
  "GET /v1/api/how-tos": connectionKey,
  "GET /v1/api/how-tos/:id": connectionKey,

  "GET /v1/api/organizations/:orgId/connections/options": "customer",
  "GET /v1/api/organizations/:orgId/connections": "customer",
  "POST /v1/api/organizations/:orgId/connections": "customer",
  "DELETE /v1/api/organizations/:orgId/connections/:connectionId": "customer",

  "GET /v1/api/staff/organizations/:orgId/policy": { staff: "admin" },
  "PUT /v1/api/staff/organizations/:orgId/policy": { staff: "admin" }
});
