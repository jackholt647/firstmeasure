import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authContextFromRequest, hasPermission, requirePlatformAuth } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { PlatformError } from "../platform/errors.js";
import { ACCESS_TOKEN_PREFIX, API_CAPABILITY, CONNECT_PERMISSION, WRITE_PERMISSION, callerForConnection, connectionOf, hash, requireMayConnect, type ClientKind, type ConnectionScope } from "./keys.js";
import { apiAccessStore, json, num, text, type Row } from "./storage.js";

/**
 * The FirstMate API's OAuth 2.1 authorization server (docs/architecture/api-access.md, "Credentials"), for hosted
 * clients that connect with a button (claude.ai, Claude Desktop, ChatGPT) and any MCP client that speaks the MCP
 * authorization specification:
 *
 * - discovery: protected resource metadata (RFC 9728) for the MCP endpoint, authorization server metadata (RFC 8414,
 *   and the same document at the OpenID discovery paths clients also try);
 * - dynamic client registration (RFC 7591);
 * - authorization code with PKCE (S256 only), exact redirect URI matching (a loopback redirect may change its port,
 *   RFC 8252), the resource indicator (RFC 8707) bound to the MCP URL, the `iss` response parameter (RFC 9207);
 * - one-hour access tokens, 90-day refresh tokens that rotate on every use (a reused refresh token revokes the
 *   connection), revocation (RFC 7009).
 *
 * Approving the consent screen and exchanging the code makes an ordinary connection (`credential_kind: "oauth"`), so it
 * is listed, checked and revoked exactly like a personal key, and its access token resolves to the same `Caller`
 * (`keys.ts accessTokenCaller`). Only hashes of codes, tokens, request ids and client secrets are stored. Nothing
 * personal is ever put in a URL: the sign-in redirect and the consent page carry only the pending request's id.
 */
export const OAUTH_BASE = "/v1/api/oauth";
export const MCP_PATH = "/v1/api/mcp";
export const API_ROOT_PATH = "/v1/api";
export const REFRESH_TOKEN_PREFIX = "fmrt_";
const CLIENT_PREFIX = "fmoc_";
const SECRET_PREFIX = "fmcs_";
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 90 * 86_400_000;
const CONNECTION_TTL_MS = 90 * 86_400_000;
const CODE_TTL_MS = 60_000;
const REQUEST_TTL_MS = 15 * 60_000;
export const SCOPES = ["read", "write"] as const;

// --- Small helpers

const token = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const param = (source: unknown, key: string) => {
  const value = (source && typeof source === "object" ? (source as Record<string, unknown>)[key] : undefined);
  return typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const sameSecret = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** This server's public origin, from the request (nginx passes Host and the load balancer's X-Forwarded-Proto). */
export function publicOrigin(request: FastifyRequest) {
  const host = text(request.headers.host).trim().toLowerCase();
  const safeHost = /^[a-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : "localhost";
  const forwarded = text(request.headers["x-forwarded-proto"]).split(",")[0]!.trim().toLowerCase();
  const proto = forwarded === "https" || (!forwarded && request.protocol === "https") ? "https" : "http";
  return `${proto}://${safeHost}`;
}
export const issuerFor = (request: FastifyRequest) => publicOrigin(request) + OAUTH_BASE;
export const mcpResourceFor = (request: FastifyRequest) => publicOrigin(request) + MCP_PATH;
/** Where an MCP client finds the protected resource metadata. Under /v1 so it is reachable whatever the web server does with /.well-known. */
export const resourceMetadataUrl = (request: FastifyRequest) => `${publicOrigin(request)}${OAUTH_BASE}/protected-resource`;
export const wwwAuthenticate = (request: FastifyRequest) => `Bearer realm="firstmate", resource_metadata="${resourceMetadataUrl(request)}", scope="${SCOPES.join(" ")}"`;

/** RFC 8707: the token is for the FirstMate API; the MCP URL (what MCP clients send) or the API root. */
function acceptedResource(request: FastifyRequest, resource: string) {
  if (!resource) return mcpResourceFor(request);
  const trimmed = resource.replace(/\/+$/, "");
  const origin = publicOrigin(request);
  return trimmed === origin + MCP_PATH || trimmed === origin + API_ROOT_PATH ? trimmed : "";
}

class OAuthError extends Error {
  constructor(readonly error: string, readonly description: string, readonly status = 400) { super(description); }
}
const sendOAuthError = (reply: FastifyReply, error: OAuthError) =>
  reply.code(error.status).header("Cache-Control", "no-store").send({ error: error.error, error_description: error.description });

// Per-address limits for the unauthenticated endpoints (each web node counts its own).
const windows = new Map<string, { start: number; count: number }>();
function limit(bucket: string, request: FastifyRequest, max: number, windowMs: number) {
  const key = `${bucket}:${request.ip}`;
  const now = Date.now();
  const entry = windows.get(key);
  if (!entry || now - entry.start > windowMs) {
    if (windows.size > 50_000) windows.clear();
    windows.set(key, { start: now, count: 1 });
    return;
  }
  if (++entry.count > max) throw new OAuthError(bucket === "register" ? "invalid_client_metadata" : "slow_down", "Too many requests from this address. Wait and try again.", 429);
}

// --- Metadata

export function protectedResourceMetadata(request: FastifyRequest) {
  return {
    resource: mcpResourceFor(request),
    authorization_servers: [issuerFor(request)],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "FirstMate",
    resource_documentation: `${publicOrigin(request)}/documentation/`
  };
}

export function authorizationServerMetadata(request: FastifyRequest) {
  const issuer = issuerFor(request);
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    revocation_endpoint: `${issuer}/revoke`,
    scopes_supported: [...SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    authorization_response_iss_parameter_supported: true,
    // What OpenID discovery readers expect to find; no ID tokens are issued.
    subject_types_supported: ["public"],
    service_documentation: `${publicOrigin(request)}/documentation/`
  };
}

// --- Clients (RFC 7591)

type Client = { client_id: string; name: string; redirect_uris: string[]; client_uri: string; auth_method: "none" | "client_secret_post" | "client_secret_basic"; secret_hash: string };
const clientOf = (row: Row): Client => ({
  client_id: text(row.client_id), name: text(row.name), redirect_uris: json<string[]>(row.redirect_uris_json, []), client_uri: text(row.client_uri),
  auth_method: (["client_secret_post", "client_secret_basic"].includes(text(row.auth_method)) ? text(row.auth_method) : "none") as Client["auth_method"], secret_hash: text(row.secret_hash)
});
async function readClient(clientId: string) {
  if (!clientId.startsWith(CLIENT_PREFIX) || clientId.length > 100) return null;
  const row = await apiAccessStore().prepare("SELECT * FROM api_oauth_clients WHERE client_id=?").get(clientId);
  return row ? clientOf(row) : null;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "filesystem:"]);
/** A redirect URI a client may register: https, http on a loopback address, or an app's own scheme (RFC 8252). */
function validRedirectUri(raw: string) {
  if (raw.length > 500) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.hash || raw.includes("#") || url.username || url.password) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  return !BLOCKED_SCHEMES.has(url.protocol) && /^[a-z][a-z0-9+.-]*:$/.test(url.protocol);
}
/** Exact match; a loopback http redirect may differ only in its port (native apps take a free port, RFC 8252 7.3). */
function redirectMatches(registered: string, requested: string) {
  if (registered === requested) return true;
  try {
    const a = new URL(registered), b = new URL(requested);
    return a.protocol === "http:" && b.protocol === "http:" && LOOPBACK_HOSTS.has(a.hostname) && a.hostname === b.hostname
      && a.pathname === b.pathname && a.search === b.search && !b.hash;
  } catch { return false; }
}

export async function registerClient(request: FastifyRequest, body: unknown) {
  limit("register", request, 20, 3_600_000);
  limit("register-all", { ip: "*" } as FastifyRequest, 600, 3_600_000);
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const redirectUris = Array.isArray(input.redirect_uris) ? input.redirect_uris.map(String) : [];
  if (!redirectUris.length || redirectUris.length > 10) throw new OAuthError("invalid_redirect_uri", "Register between one and ten redirect_uris.");
  const bad = redirectUris.find((uri) => !validRedirectUri(uri));
  if (bad) throw new OAuthError("invalid_redirect_uri", "Redirect URIs must be https, http on localhost, or an app's own scheme, without a fragment.");
  const method = input.token_endpoint_auth_method === undefined ? "none" : String(input.token_endpoint_auth_method);
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) throw new OAuthError("invalid_client_metadata", "token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.");
  const grants = Array.isArray(input.grant_types) ? input.grant_types.map(String) : ["authorization_code", "refresh_token"];
  if (grants.some((grant) => grant !== "authorization_code" && grant !== "refresh_token")) throw new OAuthError("invalid_client_metadata", "Only the authorization_code and refresh_token grants are offered.");
  const responseTypes = Array.isArray(input.response_types) ? input.response_types.map(String) : ["code"];
  if (responseTypes.some((type) => type !== "code")) throw new OAuthError("invalid_client_metadata", "Only the code response type is offered.");
  const name = text(input.client_name).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || "An MCP client";
  const clientUri = typeof input.client_uri === "string" && /^https:\/\//.test(input.client_uri) && input.client_uri.length <= 300 ? input.client_uri : "";
  const clientId = CLIENT_PREFIX + randomUUID().replace(/-/g, "");
  const secret = method === "none" ? "" : token(SECRET_PREFIX);
  const now = Date.now();
  await apiAccessStore().prepare("INSERT INTO api_oauth_clients (client_id, name, redirect_uris_json, client_uri, auth_method, secret_hash, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(clientId, name, JSON.stringify(redirectUris), clientUri, method, secret ? hash(secret) : "", now);
  return {
    client_id: clientId, client_id_issued_at: Math.floor(now / 1000), ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    ...(clientUri ? { client_uri: clientUri } : {})
  };
}

/** The client of a token or revocation request, with its secret checked when it registered one. */
async function authenticateClient(request: FastifyRequest, body: Record<string, unknown>) {
  let clientId = param(body, "client_id");
  let secret = param(body, "client_secret");
  const basic = /^Basic\s+(\S+)$/i.exec(text(request.headers.authorization));
  if (basic) {
    const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
    const at = decoded.indexOf(":");
    if (at < 0) throw new OAuthError("invalid_client", "The client credentials are malformed.", 401);
    clientId = decodeURIComponent(decoded.slice(0, at));
    secret = decodeURIComponent(decoded.slice(at + 1));
  }
  const client = await readClient(clientId);
  if (!client) throw new OAuthError("invalid_client", "Unknown client. Register again.", 401);
  if (client.auth_method !== "none" && !(secret && sameSecret(hash(secret), client.secret_hash))) throw new OAuthError("invalid_client", "The client secret is wrong.", 401);
  return client;
}

// --- Authorization request and consent

type PendingRequest = { client_id: string; redirect_uri: string; state: string; code_challenge: string; scope: string; resource: string; issuer: string; expires_at: number };

/** Redirect back to the client with an error (only once the client and its redirect URI are known to be genuine). */
function errorRedirect(redirectUri: string, error: string, description: string, state: string, issuer: string) {
  const url = new URL(redirectUri);
  url.searchParams.set("error", error);
  url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

/** GET /authorize: check the request, remember it, send the person to the consent screen (signing in first if needed). */
export async function startAuthorization(request: FastifyRequest, reply: FastifyReply) {
  const query = request.query as Record<string, unknown>;
  const issuer = issuerFor(request);
  const client = await readClient(param(query, "client_id"));
  if (!client) return page(reply, 400, "This connection request is not valid", "<p>The app asking to connect is not registered with FirstMate, or its registration expired. Start the connection again from the app.</p>");
  const requested = param(query, "redirect_uri");
  const redirectUri = requested ? client.redirect_uris.find((uri) => redirectMatches(uri, requested)) && requested : client.redirect_uris.length === 1 ? client.redirect_uris[0]! : "";
  if (!redirectUri) return page(reply, 400, "This connection request is not valid", "<p>The app asked FirstMate to send you back to an address it did not register. Nothing was connected. Start the connection again from the app.</p>");
  const state = param(query, "state");
  const fail = (error: string, description: string) => reply.redirect(errorRedirect(redirectUri, error, description, state.slice(0, 2000), issuer), 302);
  if (param(query, "response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  const challenge = param(query, "code_challenge");
  if (param(query, "code_challenge_method") !== "S256" || !/^[A-Za-z0-9._~-]{43,128}$/.test(challenge)) return fail("invalid_request", "PKCE is required: send a code_challenge with code_challenge_method=S256.");
  if (state.length > 2000) return fail("invalid_request", "state is too long.");
  const resource = acceptedResource(request, param(query, "resource"));
  if (!resource) return fail("invalid_target", `The resource must be ${mcpResourceFor(request)}.`);
  const scope = param(query, "scope").split(/\s+/).filter((item) => (SCOPES as readonly string[]).includes(item)).join(" ");
  const id = randomBytes(24).toString("base64url");
  const now = Date.now();
  const db = apiAccessStore();
  await db.prepare("DELETE FROM api_oauth_requests WHERE expires_at<?").run(now);
  await db.prepare("INSERT INTO api_oauth_requests (id_hash, client_id, redirect_uri, state, code_challenge, scope, resource, issuer, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(hash(id), client.client_id, redirectUri, state, challenge, scope, resource, issuer, now, now + REQUEST_TTL_MS);
  const consentPath = `${OAUTH_BASE}/consent?request=${id}`;
  if (await authContextFromRequest(request).catch(() => null)) return reply.redirect(consentPath, 302);
  return reply.redirect(`/portal/login.php?redirect=${encodeURIComponent(consentPath)}`, 302);
}

async function readPending(id: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(id)) return null;
  const row = await apiAccessStore().prepare("SELECT * FROM api_oauth_requests WHERE id_hash=?").get(hash(id));
  if (!row || num(row.expires_at) <= Date.now()) return null;
  return { client_id: text(row.client_id), redirect_uri: text(row.redirect_uri), state: text(row.state), code_challenge: text(row.code_challenge), scope: text(row.scope),
    resource: text(row.resource), issuer: text(row.issuer), expires_at: num(row.expires_at) } satisfies PendingRequest;
}

const expired = (reply: FastifyReply) => page(reply, 400, "This connection request has expired", "<p>Connection requests last fifteen minutes and can be used once. Start the connection again from the app.</p>");

function hostOf(uri: string) { try { const url = new URL(uri); return url.host || url.protocol.replace(/:$/, ""); } catch { return uri; } }

export const AGENTS_CANNOT = [
  "charge, refund or save a card, or set up autopay",
  "send a text, email or call, or send a document for signature",
  "change anything in payments or payroll (they can only read them)",
  "read fields FirstMate marks as sensitive",
  "do anything you cannot do yourself in FirstMate"
];

/** GET /consent: who is connecting what, and what it will be able to do. */
export async function showConsent(request: FastifyRequest, reply: FastifyReply) {
  const id = param(request.query, "request");
  const pending = await readPending(id);
  if (!pending) return expired(reply);
  const client = await readClient(pending.client_id);
  if (!client) return expired(reply);
  const auth = await requirePlatformAuth(request);
  const personName = escapeHtml(text(auth.user.name || auth.identity.name || auth.user.email || auth.identity.email || "you"));
  const personEmail = escapeHtml(text(auth.user.email || auth.identity.email));
  const orgName = escapeHtml(text(auth.organization.name || "your organization"));
  const clientName = escapeHtml(client.name);
  const host = escapeHtml(hostOf(pending.redirect_uri));
  const who = `<div class="who"><div><span>Signed in as</span><strong>${personName}</strong>${personEmail && personEmail !== personName ? `<small>${personEmail}</small>` : ""}</div><div><span>Organization</span><strong>${orgName}</strong></div></div>
    <p class="switch">Not the right person or organization? <a href="/portal/">Switch in FirstMate</a>, then start the connection again from the app.</p>`;
  const denyUrl = errorRedirect(pending.redirect_uri, "access_denied", "The person did not allow the connection.", pending.state, pending.issuer);
  const apiOn = await isCapabilityEnabled(auth.orgId, API_CAPABILITY);
  if (!apiOn || !hasPermission(auth, CONNECT_PERMISSION)) {
    await apiAccessStore().prepare("DELETE FROM api_oauth_requests WHERE id_hash=?").run(hash(id));
    const reason = !apiOn ? `${orgName} has the FirstMate API turned off.` : "Your role does not allow connecting agents. Ask an administrator.";
    return page(reply, 403, `${clientName} cannot connect`, `${who}<p class="refusal">${reason}</p><a class="button secondary" href="${escapeHtml(denyUrl)}">Back to ${clientName}</a>`);
  }
  const mayWrite = hasPermission(auth, WRITE_PERMISSION);
  const wantsWrite = pending.scope.split(" ").includes("write") || !pending.scope;
  const choice = mayWrite
    ? `<fieldset><legend>What ${clientName} may do</legend>
        <label><input type="radio" name="access" value="read"${wantsWrite ? "" : " checked"}> <span><strong>Read only</strong><small>Look things up. It cannot change anything.</small></span></label>
        <label><input type="radio" name="access" value="read_write"${wantsWrite ? " checked" : ""}> <span><strong>Read and make changes</strong><small>Look things up and make changes you could make yourself.</small></span></label>
      </fieldset>`
    : `<input type="hidden" name="access" value="read"><p class="note"><strong>Read only.</strong> ${clientName} can look things up but not change anything: your role does not allow connected agents to make changes.</p>`;
  const body = `${who}
    <p>${clientName} wants to connect to FirstMate as you. It will send you back to <strong>${host}</strong>.</p>
    <form method="post" action="${OAUTH_BASE}/consent">
      <input type="hidden" name="request" value="${escapeHtml(id)}">
      <input type="hidden" name="csrf" value="${escapeHtml(auth.csrfToken)}">
      ${choice}
      <div class="rules"><strong>Connected agents never</strong><ul>${AGENTS_CANNOT.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      <p>Everything it does runs as you, with your permissions as they are at the time, and is recorded in history as made by this connection. You can disconnect it at any time in Settings › API &amp; agents.</p></div>
      <div class="actions"><button type="submit" name="decision" value="deny" class="secondary">Cancel</button><button type="submit" name="decision" value="approve">Allow</button></div>
    </form>`;
  return page(reply, 200, `Connect ${clientName} to FirstMate?`, body);
}

/** POST /consent: the person's answer. Approving issues a one-minute, single-use code for the client to exchange. */
export async function answerConsent(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const auth = await requirePlatformAuth(request);
  if (!auth.csrfToken || !sameSecret(param(body, "csrf"), auth.csrfToken)) return page(reply, 403, "This page expired", "<p>Go back to the app and start the connection again.</p>");
  const id = param(body, "request");
  const pending = await readPending(id);
  const db = apiAccessStore();
  // Single use: whoever deletes the row answers it.
  if (!pending || !(await db.prepare("DELETE FROM api_oauth_requests WHERE id_hash=?").run(hash(id))).changes) return expired(reply);
  if (param(body, "decision") !== "approve") return reply.redirect(errorRedirect(pending.redirect_uri, "access_denied", "The person did not allow the connection.", pending.state, pending.issuer), 303);
  try { await requireMayConnect(auth); } catch (error) {
    return reply.redirect(errorRedirect(pending.redirect_uri, "access_denied", (error as Error).message, pending.state, pending.issuer), 303);
  }
  const scope: ConnectionScope = param(body, "access") === "read_write" && hasPermission(auth, WRITE_PERMISSION) ? "read_write" : "read";
  const code = randomBytes(32).toString("base64url");
  const now = Date.now();
  await db.prepare("DELETE FROM api_oauth_codes WHERE expires_at<?").run(now - 86_400_000);
  await db.prepare("INSERT INTO api_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, resource, organization_id, user_id, scope, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(hash(code), pending.client_id, pending.redirect_uri, pending.code_challenge, pending.resource, auth.orgId, auth.userId, scope, now, now + CODE_TTL_MS);
  const url = new URL(pending.redirect_uri);
  url.searchParams.set("code", code);
  if (pending.state) url.searchParams.set("state", pending.state);
  url.searchParams.set("iss", pending.issuer);
  return reply.redirect(url.toString(), 303);
}

// --- Tokens

function clientKindFor(client: Client): ClientKind {
  const words = `${client.name} ${client.redirect_uris.join(" ")}`.toLowerCase();
  if (/claude/.test(words)) return "claude";
  if (/chatgpt|openai/.test(words)) return "chatgpt";
  if (/cursor/.test(words)) return "cursor";
  if (/codex/.test(words)) return "codex";
  if (/antigravity/.test(words)) return "antigravity";
  return "other";
}

async function issueTokens(connectionId: string, client: Client, resource: string, scope: ConnectionScope) {
  const access = token(ACCESS_TOKEN_PREFIX);
  const refresh = token(REFRESH_TOKEN_PREFIX);
  const now = Date.now();
  const insert = apiAccessStore().prepare("INSERT INTO api_oauth_tokens (token_hash, kind, connection_id, client_id, resource, created_at, expires_at) VALUES (?,?,?,?,?,?,?)");
  await insert.run(hash(access), "access", connectionId, client.client_id, resource, now, now + ACCESS_TTL_S * 1000);
  await insert.run(hash(refresh), "refresh", connectionId, client.client_id, resource, now, now + REFRESH_TTL_MS);
  await apiAccessStore().prepare("UPDATE api_oauth_clients SET last_used_at=? WHERE client_id=?").run(now, client.client_id);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scope === "read_write" ? "read write" : "read" };
}

async function exchangeCode(request: FastifyRequest, client: Client, body: Record<string, unknown>) {
  limit("token", request, 60, 60_000);
  const code = param(body, "code");
  const db = apiAccessStore();
  const row = code ? await db.prepare("SELECT * FROM api_oauth_codes WHERE code_hash=?").get(hash(code)) : undefined;
  if (!row || text(row.client_id) !== client.client_id) throw new OAuthError("invalid_grant", "The code is not valid.");
  // Single use: a second exchange fails, and whatever the first one produced stops working (OAuth 2.1, 4.1.3).
  if (!(await db.prepare("UPDATE api_oauth_codes SET used_at=? WHERE code_hash=? AND used_at=0").run(Date.now(), hash(code))).changes) {
    const first = await db.prepare("SELECT connection_id FROM api_oauth_codes WHERE code_hash=?").get(hash(code));
    if (text(first?.connection_id)) await revokeConnectionTokens(text(first!.connection_id), "oauth_code_reuse");
    throw new OAuthError("invalid_grant", "The code was already used.");
  }
  if (num(row.expires_at) <= Date.now()) throw new OAuthError("invalid_grant", "The code expired. Start the connection again.");
  const redirectUri = param(body, "redirect_uri");
  if (redirectUri && redirectUri !== text(row.redirect_uri)) throw new OAuthError("invalid_grant", "redirect_uri does not match the authorization request.");
  const verifier = param(body, "code_verifier");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || createHash("sha256").update(verifier).digest("base64url") !== text(row.code_challenge)) throw new OAuthError("invalid_grant", "The PKCE code_verifier does not match.");
  const resourceParam = param(body, "resource");
  if (resourceParam && acceptedResource(request, resourceParam) !== text(row.resource)) throw new OAuthError("invalid_target", "The resource does not match the authorization request.");
  const scope: ConnectionScope = text(row.scope) === "read_write" ? "read_write" : "read";
  const now = Date.now();
  const connectionId = "conn_" + randomUUID().replace(/-/g, "").slice(0, 16);
  await db.prepare(`INSERT INTO api_access_connections (id, organization_id, user_id, name, client_kind, scope, credential_kind, key_hash, prefix, created_at, expires_at, oauth_client_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(connectionId, text(row.organization_id), text(row.user_id), client.name, clientKindFor(client), scope, "oauth",
    // Never a usable key: a random value's hash keeps the column unique; keys are only ever looked up by `fmpk_` hashes.
    hash("oauth:" + randomBytes(32).toString("base64url")), `oauth · ${hostOf(text(row.redirect_uri))}`.slice(0, 60), now, now + CONNECTION_TTL_MS, client.client_id);
  // The token's person must still be able to connect right now.
  const connection = connectionOf((await db.prepare("SELECT * FROM api_access_connections WHERE id=?").get(connectionId))!);
  if (!(await callerForConnection(connection))) {
    await db.prepare("UPDATE api_access_connections SET revoked_at=?, revoked_by='oauth_exchange' WHERE id=?").run(now, connectionId);
    throw new OAuthError("invalid_grant", "This person can no longer connect agents.");
  }
  await db.prepare("UPDATE api_oauth_codes SET connection_id=? WHERE code_hash=?").run(connectionId, hash(code));
  return issueTokens(connectionId, client, text(row.resource), scope);
}

async function revokeConnectionTokens(connectionId: string, by: string) {
  const db = apiAccessStore();
  const now = Date.now();
  await db.prepare("UPDATE api_access_connections SET revoked_at=?, revoked_by=? WHERE id=? AND revoked_at=0").run(now, by, connectionId);
  await db.prepare("UPDATE api_oauth_tokens SET revoked_at=? WHERE connection_id=? AND revoked_at=0").run(now, connectionId);
}

async function refresh(request: FastifyRequest, client: Client, body: Record<string, unknown>) {
  limit("token", request, 60, 60_000);
  const presented = param(body, "refresh_token");
  const db = apiAccessStore();
  const row = presented.startsWith(REFRESH_TOKEN_PREFIX) ? await db.prepare("SELECT * FROM api_oauth_tokens WHERE token_hash=? AND kind='refresh'").get(hash(presented)) : undefined;
  if (!row || text(row.client_id) !== client.client_id) throw new OAuthError("invalid_grant", "The refresh token is not valid.");
  if (num(row.used_at)) {
    // A rotated refresh token came back: someone else holds a copy. End the whole connection (OAuth 2.1, 4.3.1).
    await revokeConnectionTokens(text(row.connection_id), "oauth_refresh_reuse");
    throw new OAuthError("invalid_grant", "The refresh token was already used. The connection was ended; connect again.");
  }
  if (num(row.revoked_at) || num(row.expires_at) <= Date.now()) throw new OAuthError("invalid_grant", "The refresh token expired or was revoked. Connect again.");
  const resourceParam = param(body, "resource");
  if (resourceParam && acceptedResource(request, resourceParam) !== text(row.resource)) throw new OAuthError("invalid_target", "The resource does not match this grant.");
  const connectionRow = await db.prepare("SELECT * FROM api_access_connections WHERE id=?").get(text(row.connection_id));
  const connection = connectionRow ? connectionOf(connectionRow) : null;
  if (!connection || !(await callerForConnection(connection))) throw new OAuthError("invalid_grant", "The connection was revoked, expired, or its person can no longer connect agents.");
  if (!(await db.prepare("UPDATE api_oauth_tokens SET used_at=? WHERE token_hash=? AND used_at=0").run(Date.now(), hash(presented))).changes) {
    await revokeConnectionTokens(connection.id, "oauth_refresh_reuse");
    throw new OAuthError("invalid_grant", "The refresh token was already used.");
  }
  const now = Date.now();
  // An active connection stays alive while its client keeps refreshing.
  await db.prepare("UPDATE api_access_connections SET expires_at=? WHERE id=? AND expires_at<?").run(now + CONNECTION_TTL_MS, connection.id, now + CONNECTION_TTL_MS);
  await db.prepare("DELETE FROM api_oauth_tokens WHERE connection_id=? AND expires_at<?").run(connection.id, now - 86_400_000);
  return issueTokens(connection.id, client, text(row.resource), connection.scope);
}

export async function tokenEndpoint(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    const client = await authenticateClient(request, body);
    const grant = param(body, "grant_type");
    const result = grant === "authorization_code" ? await exchangeCode(request, client, body)
      : grant === "refresh_token" ? await refresh(request, client, body)
      : (() => { throw new OAuthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token."); })();
    return reply.header("Cache-Control", "no-store").header("Pragma", "no-cache").send(result);
  } catch (error) {
    if (error instanceof OAuthError) return sendOAuthError(reply, error);
    if (error instanceof PlatformError && error.statusCode === 429) return sendOAuthError(reply, new OAuthError("slow_down", error.message, 429));
    throw error;
  }
}

/** RFC 7009. Revoking a refresh token ends the connection; revoking an access token ends that token. Unknown tokens answer 200. */
export async function revokeEndpoint(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    limit("token", request, 60, 60_000);
    const client = await authenticateClient(request, body);
    const presented = param(body, "token");
    const db = apiAccessStore();
    const row = presented ? await db.prepare("SELECT * FROM api_oauth_tokens WHERE token_hash=?").get(hash(presented)) : undefined;
    if (row && text(row.client_id) === client.client_id) {
      if (text(row.kind) === "refresh") await revokeConnectionTokens(text(row.connection_id), "oauth_client");
      else await db.prepare("UPDATE api_oauth_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at=0").run(Date.now(), hash(presented));
    }
    return reply.header("Cache-Control", "no-store").send({});
  } catch (error) {
    if (error instanceof OAuthError) return sendOAuthError(reply, error);
    throw error;
  }
}

export async function registrationEndpoint(request: FastifyRequest, reply: FastifyReply) {
  try { return reply.code(201).header("Cache-Control", "no-store").send(await registerClient(request, request.body)); } catch (error) {
    if (error instanceof OAuthError) return sendOAuthError(reply, error);
    throw error;
  }
}

// --- Pages

function page(reply: FastifyReply, status: number, title: string, body: string) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f4f6f8;color:#1d2733}
main{max-width:520px;margin:6vh auto;padding:0 16px}.card{background:#fff;border:1px solid #dfe4ea;border-radius:12px;padding:28px}
.brand{font-weight:700;letter-spacing:.02em;color:#0b5cad;margin-bottom:14px}h1{font-size:21px;line-height:1.3;margin:0 0 16px}
.who{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f4f6f8;border-radius:8px;padding:12px 14px}.who span{display:block;font-size:12px;color:#5b6876}
.who strong{display:block;overflow-wrap:anywhere}.who small{display:block;color:#5b6876;overflow-wrap:anywhere}.switch{font-size:13px;color:#5b6876;margin:8px 0 16px}
fieldset{border:0;padding:0;margin:16px 0}legend{font-weight:600;margin-bottom:8px}label{display:flex;gap:10px;align-items:flex-start;border:1px solid #dfe4ea;border-radius:8px;padding:10px 12px;margin-bottom:8px;cursor:pointer}
label small{display:block;color:#5b6876}input[type=radio]{margin-top:4px}.note{background:#f4f6f8;border-radius:8px;padding:10px 12px}
.rules{border-top:1px solid #dfe4ea;margin-top:16px;padding-top:12px;font-size:14px}.rules ul{margin:6px 0 8px;padding-left:20px}.rules p{color:#5b6876;margin:0}
.actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}button,.button{font:inherit;font-weight:600;border-radius:8px;padding:9px 18px;border:1px solid #0b5cad;background:#0b5cad;color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
.secondary{background:#fff;color:#1d2733;border-color:#c5cdd6}.refusal{background:#fff4f2;border:1px solid #f3c7bf;border-radius:8px;padding:10px 12px}
a{color:#0b5cad}@media (max-width:420px){.who{grid-template-columns:1fr}}
</style></head><body><main><div class="card"><div class="brand">FirstMate</div><h1>${title}</h1>${body}</div></main></body></html>`;
  return reply.code(status).header("Cache-Control", "no-store").header("X-Frame-Options", "DENY").header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .type("text/html; charset=utf-8").send(html);
}

// --- Routes

/** The OAuth routes under `/v1/api/oauth` (access declared in route-access.ts). */
export async function registerOAuthRoutes(app: FastifyInstance) {
  app.get("/oauth/protected-resource", async (request, reply) => reply.header("Cache-Control", "public, max-age=300").send(protectedResourceMetadata(request)));
  app.get("/oauth/.well-known/oauth-authorization-server", async (request, reply) => reply.header("Cache-Control", "public, max-age=300").send(authorizationServerMetadata(request)));
  app.get("/oauth/.well-known/openid-configuration", async (request, reply) => reply.header("Cache-Control", "public, max-age=300").send(authorizationServerMetadata(request)));
  app.post("/oauth/register", { bodyLimit: 32_000 }, registrationEndpoint);
  app.get("/oauth/authorize", startAuthorization);
  app.get("/oauth/consent", showConsent);
  app.post("/oauth/consent", { bodyLimit: 16_000 }, answerConsent);
  app.post("/oauth/token", { bodyLimit: 16_000 }, tokenEndpoint);
  app.post("/oauth/revoke", { bodyLimit: 16_000 }, revokeEndpoint);
}

/**
 * The same metadata at the root well-known paths MCP clients try first (RFC 9728 and RFC 8414 path insertion). These
 * reach Node only where the web server sends `/.well-known/oauth-*` and `/.well-known/openid-configuration/*` to it
 * (deploy/digitalocean/nginx-development-web.conf).
 */
export async function registerOAuthWellKnown(app: FastifyInstance) {
  const prm = async (request: FastifyRequest, reply: FastifyReply) => reply.header("Cache-Control", "public, max-age=300").send(protectedResourceMetadata(request));
  const asm = async (request: FastifyRequest, reply: FastifyReply) => reply.header("Cache-Control", "public, max-age=300").send(authorizationServerMetadata(request));
  app.get("/.well-known/oauth-protected-resource", prm);
  app.get("/.well-known/oauth-protected-resource/v1/api/mcp", prm);
  app.get("/.well-known/oauth-protected-resource/v1/api", prm);
  app.get("/.well-known/oauth-authorization-server/v1/api/oauth", asm);
  app.get("/.well-known/openid-configuration/v1/api/oauth", asm);
}
