/**
 * `/v1/api`: the FirstMate API (docs/architecture/api-access.md). Connection routes carry their own proof, a
 * connection key or OAuth access token, checked by every handler (`requireCaller`); management routes are the signed-in person, and the
 * handler checks the organization, the switch and the permissions; the organization policy is FirstMate staff only.
 */
import { registerRouteAccessTable, type RouteAccess } from "../platform/security/route-access.js";

const connectionKey: RouteAccess = { public: "FirstMate API: the handler requires a live connection key (api-access/keys.ts requireCaller)" };

registerRouteAccessTable({
  "POST /v1/api/mcp": connectionKey,
  "GET /v1/api/mcp": { public: "MCP stream probe: always answers 405, reveals nothing" },
  "DELETE /v1/api/mcp": { public: "MCP session close: always answers 405, reveals nothing" },
  "GET /v1/api/reference": { public: "Public API reference: the published operation catalog with no organization, person or key data (api-access/reference.ts)" },
  "GET /v1/api/reference/changelog": { public: "Public API changelog generated from the catalog snapshot" },
  "GET /v1/api/reference/:kind/:id": { public: "Public API reference for one operation: schemas and exposure, no organization data" },
  "GET /v1/api/llms.txt": { public: "Plain-text guide to the FirstMate API for language models, built from the public reference" },
  "GET /v1/api/llms-full.txt": { public: "The llms.txt guide with every public operation and its description" },
  "GET /v1/api/install.md": { public: "How an agent installs the FirstMate MCP server, built from the shared setup snippets" },
  "GET /v1/api/catalog": connectionKey,
  "GET /v1/api/operations/:kind/:id": connectionKey,
  "POST /v1/api/data/read": connectionKey,
  "POST /v1/api/data/list": connectionKey,
  "POST /v1/api/actions/invoke": connectionKey,
  "GET /v1/api/how-tos": connectionKey,
  "GET /v1/api/how-tos/:id": connectionKey,

  // OAuth (api-access/oauth.ts): discovery documents are public by design; registration, authorize, token and revoke
  // carry their own proof (PKCE, the one-time code, the refresh token, the client secret) and are rate limited.
  "GET /v1/api/oauth/protected-resource": { public: "OAuth protected resource metadata (RFC 9728): a fixed public document" },
  "GET /v1/api/oauth/.well-known/oauth-authorization-server": { public: "OAuth authorization server metadata (RFC 8414): a fixed public document" },
  "GET /v1/api/oauth/.well-known/openid-configuration": { public: "OAuth authorization server metadata at the OpenID discovery path: a fixed public document" },
  "POST /v1/api/oauth/register": { public: "OAuth dynamic client registration (RFC 7591): anyone may register a client, rate limited; a client alone can do nothing" },
  "GET /v1/api/oauth/authorize": { public: "OAuth authorization request: remembers the request and sends the person to sign in and the consent screen" },
  "POST /v1/api/oauth/token": { public: "OAuth token endpoint: the handler requires a one-time code with its PKCE verifier, or a refresh token" },
  "POST /v1/api/oauth/revoke": { public: "OAuth revocation (RFC 7009): the token presented is its own proof" },
  "GET /v1/api/oauth/consent": "customer",
  "POST /v1/api/oauth/consent": "customer",

  "GET /v1/api/organizations/:orgId/connections/options": "customer",
  "GET /v1/api/organizations/:orgId/connections": "customer",
  "POST /v1/api/organizations/:orgId/connections": "customer",
  "DELETE /v1/api/organizations/:orgId/connections/:connectionId": "customer",

  "GET /v1/api/staff/organizations/:orgId/policy": { staff: "admin" },
  "PUT /v1/api/staff/organizations/:orgId/policy": { staff: "admin" }
});
