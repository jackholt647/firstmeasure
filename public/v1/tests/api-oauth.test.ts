import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// The FirstMate API's OAuth 2.1 authorization server (api-access/oauth.ts, docs/architecture/api-access.md
// "Credentials"): a hosted client registers, the person approves on FirstMate's consent screen, the client exchanges
// the code with its PKCE verifier, and the access token acts as the same connection a personal key would.
const root = await mkdtemp(path.join(os.tmpdir(), "api-oauth-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-api-oauth-session-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});

const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp } = await import("../src/app.js");

const app = await buildApp();
await app.ready();
after(async () => {
  await app.close();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Reply = { statusCode: number; json: () => any; body: string; headers: Record<string, unknown> };
type Person = { userId: string; cookie: string; csrf: string; call: (method: string, url: string, payload?: unknown) => Promise<Reply> };
const ORG = String((await storage.createOrganization({ name: "OAuth Test Co Roofing" })).id);
await saveCapabilityValues(ORG, { "platform.expanded_access": true, "platform.api_access": true });

async function person(name: string, permissions: Record<string, boolean>): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`;
  const userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: ORG, user_id: userId }] });
  await storage.upsertDocument(ORG, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active", access_role_ids: [], org_permissions: { level: "custom", items: permissions } } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: ORG, user_id: userId, role: "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  const csrf = String(session.session.csrf_token);
  return { userId, cookie, csrf, call: (method, url, payload) => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": csrf } }) as never };
}

const ORIGIN = "http://localhost:80";
const RESOURCE = `${ORIGIN}/v1/api/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded", ...headers } }) as unknown as Promise<Reply>;
const location = (reply: Reply) => new URL(String(reply.headers.location), ORIGIN);
const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };

async function register(redirectUris = [REDIRECT], extra: Record<string, unknown> = {}) {
  const reply = await app.inject({ method: "POST", url: "/v1/api/oauth/register", payload: { client_name: "Claude", redirect_uris: redirectUris, token_endpoint_auth_method: "none", ...extra } }) as unknown as Reply;
  assert.equal(reply.statusCode, 201, reply.body);
  return reply.json();
}

/** Authorize as `who`, answer the consent screen, return the redirect back to the client. */
async function authorize(who: Person, clientId: string, challenge: string, options: { access?: string; decision?: string; redirect?: string; scope?: string } = {}) {
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: options.redirect ?? REDIRECT, code_challenge: challenge, code_challenge_method: "S256",
    state: "state-123", resource: RESOURCE, scope: options.scope ?? "read write" });
  const started = await app.inject({ method: "GET", url: `/v1/api/oauth/authorize?${query}`, headers: { cookie: who.cookie } }) as unknown as Reply;
  assert.equal(started.statusCode, 302, started.body);
  const consentUrl = location(started);
  assert.equal(consentUrl.pathname, "/v1/api/oauth/consent");
  const page = await app.inject({ method: "GET", url: consentUrl.pathname + consentUrl.search, headers: { cookie: who.cookie } }) as unknown as Reply;
  const requestId = consentUrl.searchParams.get("request")!;
  if (page.statusCode !== 200) return { page };
  const consent = /name="consent" value="([^"]+)"/.exec(page.body)![1]!;
  // What a browser sends: this site's Origin on the form post (the page's referrer policy keeps it from being "null").
  const answer = await form("/v1/api/oauth/consent", { request: requestId, consent, decision: options.decision ?? "approve", access: options.access ?? "read" }, { cookie: who.cookie, origin: env.publicBaseUrl });
  return { page, answer, back: location(answer) };
}

const exchange = (clientId: string, code: string, verifier: string, redirect = REDIRECT) =>
  form("/v1/api/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE });
const refreshWith = (clientId: string, refreshToken: string) => form("/v1/api/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: RESOURCE });
const mcp = (token: string, method: string, params: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url: "/v1/api/mcp", payload: { jsonrpc: "2.0", id: 1, method, params }, headers: { authorization: `Bearer ${token}` } }) as unknown as Promise<Reply>;

async function connect(who: Person, access = "read") {
  const client = await register();
  const { verifier, challenge } = pkce();
  const { back } = await authorize(who, client.client_id, challenge, { access });
  const tokens = await exchange(client.client_id, back!.searchParams.get("code")!, verifier);
  assert.equal(tokens.statusCode, 200, tokens.body);
  return { client, tokens: tokens.json() };
}

test("discovery: a 401 points at the protected resource metadata, which names this authorization server", async () => {
  const unauthorized = await app.inject({ method: "POST", url: "/v1/api/mcp", payload: { jsonrpc: "2.0", id: 1, method: "initialize" } }) as unknown as Reply;
  assert.equal(unauthorized.statusCode, 401);
  const header = String(unauthorized.headers["www-authenticate"]);
  assert.match(header, /^Bearer /);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(header)![1]!;
  const prm = (await app.inject({ method: "GET", url: new URL(metadataUrl).pathname }) as unknown as Reply).json();
  assert.equal(prm.resource, RESOURCE);
  const issuer = prm.authorization_servers[0];
  assert.equal(issuer, `${ORIGIN}/v1/api/oauth`);
  for (const url of ["/.well-known/oauth-authorization-server/v1/api/oauth", "/.well-known/openid-configuration/v1/api/oauth", "/v1/api/oauth/.well-known/openid-configuration"]) {
    const asm = (await app.inject({ method: "GET", url }) as unknown as Reply).json();
    assert.equal(asm.issuer, issuer, url);
    assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
    assert.ok(asm.registration_endpoint && asm.token_endpoint && asm.revocation_endpoint);
  }
  assert.equal((await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/v1/api/mcp" }) as unknown as Reply).json().resource, RESOURCE);
});

test("the full flow with PKCE gives a token that acts as the person, as a read-only connection listed in Settings", async () => {
  const owner = await person("owner", { connect_api: true, connect_api_write: true, view_projects: true });
  const client = await register();
  assert.match(client.client_id, /^fmoc_/);
  assert.equal(client.client_secret, undefined, "a public client gets no secret");
  const { verifier, challenge } = pkce();
  const { page, back } = await authorize(owner, client.client_id, challenge, { access: "read" });
  assert.match(page.body, /name="access" value="read" checked/);
  assert.doesNotMatch(page.body, /value="read_write" checked/);
  assert.match(page.body, /Claude wants to connect as you/);
  assert.match(page.body, /OAuth Test Co Roofing/);
  assert.match(page.body, /claude\.ai/);
  assert.match(page.body, /Read and change/, "a person with connect_api_write is offered changes");
  assert.match(page.body, /<details class="limits">[\s\S]*Send a text, email or call/, "what agents never do is folded away, not gone");
  assert.match(page.body, /You(&#39;|')ll return to claude\.ai/);
  assert.equal(back!.origin + back!.pathname, REDIRECT);
  assert.equal(back!.searchParams.get("state"), "state-123");
  assert.equal(back!.searchParams.get("iss"), `${ORIGIN}/v1/api/oauth`);
  const tokens = await exchange(client.client_id, back!.searchParams.get("code")!, verifier);
  assert.equal(tokens.statusCode, 200, tokens.body);
  const body = tokens.json();
  assert.match(body.access_token, /^fmat_/);
  assert.match(body.refresh_token, /^fmrt_/);
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.scope, "read");
  assert.equal(body.expires_in, 3600);

  const tools = await mcp(body.access_token, "tools/list");
  assert.equal(tools.statusCode, 200, tools.body);
  assert.ok(tools.json().result.tools.some((tool: { name: string }) => tool.name === "firstmate_search"));
  const catalog = await app.inject({ method: "GET", url: "/v1/api/catalog?q=company-profile", headers: { authorization: `Bearer ${body.access_token}` } }) as unknown as Reply;
  assert.equal(catalog.statusCode, 200, "the token works on the REST routes too");

  const listed = (await owner.call("GET", `/v1/api/organizations/${ORG}/connections`)).json().connections;
  const connection = listed.find((entry: { credential_kind: string }) => entry.credential_kind === "oauth");
  assert.ok(connection, "the approved client is a connection in Settings");
  assert.equal(connection.client_kind, "claude");
  assert.equal(connection.scope, "read");
  assert.equal(connection.name, "Claude");
});

test("a read-only consent refuses a write", async () => {
  const owner = await person("readonly", { connect_api: true, connect_api_write: true, manage_company_settings: true, view_projects: true });
  const { tokens } = await connect(owner, "read");
  const invoke = await app.inject({ method: "POST", url: "/v1/api/actions/invoke", payload: { action: "company-profile.save", input: { locations: 2 } },
    headers: { authorization: `Bearer ${tokens.access_token}`, "idempotency-key": "oauth-ro" } }) as unknown as Reply;
  assert.notEqual(invoke.statusCode, 200);
  assert.match(JSON.stringify(invoke.json()), /read/i);
  const { tokens: writeTokens } = await connect(owner, "read_write");
  assert.equal(writeTokens.scope, "read write");
  const allowed = await app.inject({ method: "POST", url: "/v1/api/actions/invoke", payload: { action: "company-profile.save", input: { locations: 2 } },
    headers: { authorization: `Bearer ${writeTokens.access_token}`, "idempotency-key": "oauth-rw" } }) as unknown as Reply;
  assert.equal(allowed.statusCode, 200, allowed.body);
});

test("a client asking only for read cannot get write access even from an administrator", async () => {
  const owner = await person("readonlyclient", { connect_api: true, connect_api_write: true });
  const client = await register();
  const { verifier, challenge } = pkce();
  const { page, back } = await authorize(owner, client.client_id, challenge, { scope: "read", access: "read_write" });
  assert.doesNotMatch(page.body, /value="read_write"/);
  const tokens = (await exchange(client.client_id, back!.searchParams.get("code")!, verifier)).json();
  assert.equal(tokens.scope, "read");
});

test("without connect_api_write only read is offered, and a forged read_write answer still gets read", async () => {
  const reader = await person("reader", { connect_api: true, view_projects: true });
  const client = await register();
  const { verifier, challenge } = pkce();
  const { page, back } = await authorize(reader, client.client_id, challenge, { access: "read_write" });
  assert.doesNotMatch(page.body, /Read and change/);
  const tokens = (await exchange(client.client_id, back!.searchParams.get("code")!, verifier)).json();
  assert.equal(tokens.scope, "read");
});

test("a person without connect_api is refused at consent", async () => {
  const nobody = await person("nobody", { view_projects: true });
  const client = await register();
  const { page, answer } = await authorize(nobody, client.client_id, pkce().challenge);
  assert.equal(page.statusCode, 403);
  assert.match(page.body, /can(&#39;|')t connect/);
  assert.match(page.body, /allow connecting agents/);
  assert.equal(answer, undefined);
});

test("a wrong verifier, a wrong redirect and a reused code are refused; reusing a code ends what it made", async () => {
  const owner = await person("strict", { connect_api: true, view_projects: true });
  const client = await register();

  const first = pkce();
  const { back } = await authorize(owner, client.client_id, first.challenge);
  const wrong = await exchange(client.client_id, back!.searchParams.get("code")!, pkce().verifier);
  assert.equal(wrong.statusCode, 400);
  assert.equal(wrong.json().error, "invalid_grant");

  // An unregistered redirect never gets a code, or even a redirect: the page says so.
  const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://evil.example/callback", code_challenge: first.challenge, code_challenge_method: "S256", resource: RESOURCE });
  const badRedirect = await app.inject({ method: "GET", url: `/v1/api/oauth/authorize?${query}`, headers: { cookie: owner.cookie } }) as unknown as Reply;
  assert.equal(badRedirect.statusCode, 400);
  assert.equal(badRedirect.headers.location, undefined);
  // Nor does a different redirect at the token endpoint.
  const second = pkce();
  const { back: back2 } = await authorize(owner, client.client_id, second.challenge);
  const mismatch = await exchange(client.client_id, back2!.searchParams.get("code")!, second.verifier, "https://claude.ai/other");
  assert.equal(mismatch.json().error, "invalid_grant");

  // Plain PKCE is refused.
  const plain = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: first.verifier, code_challenge_method: "plain", state: "s", resource: RESOURCE });
  const plainReply = await app.inject({ method: "GET", url: `/v1/api/oauth/authorize?${plain}`, headers: { cookie: owner.cookie } }) as unknown as Reply;
  assert.equal(location(plainReply).searchParams.get("error"), "invalid_request");
  // A resource that is not this API is refused.
  const otherResource = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: first.challenge, code_challenge_method: "S256", resource: "https://example.com/mcp" });
  assert.equal(location(await app.inject({ method: "GET", url: `/v1/api/oauth/authorize?${otherResource}`, headers: { cookie: owner.cookie } }) as unknown as Reply).searchParams.get("error"), "invalid_target");

  const third = pkce();
  const { back: back3 } = await authorize(owner, client.client_id, third.challenge);
  const code = back3!.searchParams.get("code")!;
  const ok = await exchange(client.client_id, code, third.verifier);
  assert.equal(ok.statusCode, 200);
  const reused = await exchange(client.client_id, code, third.verifier);
  assert.equal(reused.json().error, "invalid_grant");
  assert.equal((await mcp(ok.json().access_token, "tools/list")).statusCode, 401, "a reused code revokes the tokens the first exchange made");
});

test("refresh tokens rotate, and an old refresh token coming back ends the connection", async () => {
  const owner = await person("rotator", { connect_api: true, view_projects: true });
  const { client, tokens } = await connect(owner);
  const next = await refreshWith(client.client_id, tokens.refresh_token);
  assert.equal(next.statusCode, 200, next.body);
  const rotated = next.json();
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  assert.equal((await mcp(rotated.access_token, "tools/list")).statusCode, 200);
  const replay = await refreshWith(client.client_id, tokens.refresh_token);
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json().error, "invalid_grant");
  assert.equal((await mcp(rotated.access_token, "tools/list")).statusCode, 401, "reuse of a rotated refresh token ends the connection");
  assert.equal((await refreshWith(client.client_id, rotated.refresh_token)).json().error, "invalid_grant");
});

test("revoking the connection in Settings kills its tokens, and RFC 7009 revocation ends it too", async () => {
  const owner = await person("revoker", { connect_api: true, view_projects: true });
  const { client, tokens } = await connect(owner);
  const connection = (await owner.call("GET", `/v1/api/organizations/${ORG}/connections`)).json().connections[0];
  assert.equal((await owner.call("DELETE", `/v1/api/organizations/${ORG}/connections/${connection.id}`)).statusCode, 200);
  assert.equal((await mcp(tokens.access_token, "tools/list")).statusCode, 401);
  assert.equal((await refreshWith(client.client_id, tokens.refresh_token)).json().error, "invalid_grant");

  const again = await connect(owner);
  const revoked = await form("/v1/api/oauth/revoke", { token: again.tokens.refresh_token, client_id: again.client.client_id });
  assert.equal(revoked.statusCode, 200);
  assert.equal((await mcp(again.tokens.access_token, "tools/list")).statusCode, 401);
  const after = (await owner.call("GET", `/v1/api/organizations/${ORG}/connections`)).json().connections;
  assert.ok(after.every((entry: { active: boolean }) => !entry.active));
});

test("losing connect_api stops a token at its next call, and keys keep working beside tokens", async () => {
  const owner = await person("demoted", { connect_api: true, view_projects: true });
  const { tokens } = await connect(owner);
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Script" })).json().key as string;
  assert.equal((await mcp(key, "tools/list")).statusCode, 200);
  const current = await storage.readDocument(ORG, "users", owner.userId);
  await storage.upsertDocument(ORG, "users", { id: owner.userId, data: { ...(current.data as object), access_role_ids: [], org_permissions: { level: "custom", items: { view_projects: true } } } });
  assert.equal((await mcp(tokens.access_token, "tools/list")).statusCode, 401);
  assert.equal((await mcp(key, "tools/list")).statusCode, 401);
});

test("registration refuses unsafe redirects, a confidential client must prove its secret, and declining sends access_denied", async () => {
  for (const bad of ["javascript:alert(1)", "http://evil.example/cb", "https://claude.ai/cb#frag"]) {
    const reply = await app.inject({ method: "POST", url: "/v1/api/oauth/register", payload: { client_name: "X", redirect_uris: [bad] } }) as unknown as Reply;
    assert.equal(reply.statusCode, 400, bad);
    assert.equal(reply.json().error, "invalid_redirect_uri");
  }
  const loopback = await register(["http://localhost:33418/callback"]);
  const owner = await person("decliner", { connect_api: true, view_projects: true });
  const { verifier, challenge } = pkce();
  const { back } = await authorize(owner, loopback.client_id, challenge, { redirect: "http://localhost:51234/callback" });
  assert.equal(back!.port, "51234", "a loopback redirect may change its port");
  assert.equal((await exchange(loopback.client_id, back!.searchParams.get("code")!, verifier, "http://localhost:51234/callback")).statusCode, 200);

  const confidential = await register([REDIRECT], { token_endpoint_auth_method: "client_secret_post" });
  assert.match(confidential.client_secret, /^fmcs_/);
  const second = pkce();
  const { back: back2 } = await authorize(owner, confidential.client_id, second.challenge);
  const noSecret = await exchange(confidential.client_id, back2!.searchParams.get("code")!, second.verifier);
  assert.equal(noSecret.statusCode, 401);
  assert.equal(noSecret.json().error, "invalid_client");

  const { back: declined } = await authorize(owner, loopback.client_id, pkce().challenge, { decision: "deny", redirect: "http://localhost:33418/callback" });
  assert.equal(declined!.searchParams.get("error"), "access_denied");
  assert.equal(declined!.searchParams.get("code"), null);
});

test("a signed-out person is sent to sign in, with nothing but the pending request's id in the address", async () => {
  const client = await register();
  const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256", state: "x", resource: RESOURCE });
  const reply = await app.inject({ method: "GET", url: `/v1/api/oauth/authorize?${query}` }) as unknown as Reply;
  assert.equal(reply.statusCode, 302);
  const target = location(reply);
  assert.equal(target.pathname, "/portal/login.php");
  assert.match(target.searchParams.get("redirect")!, /^\/v1\/api\/oauth\/consent\?request=[A-Za-z0-9_-]+$/);
  assert.equal((await app.inject({ method: "GET", url: target.searchParams.get("redirect")! }) as unknown as Reply).statusCode, 401, "consent itself needs the signed-in person");
});

test("approving from a real browser: the page sends a real Origin, a null Origin is still refused, and a consent token fits one request", async () => {
  const owner = await person("browser", { connect_api: true, view_projects: true });
  const client = await register();
  const start = (challenge: string) => app.inject({ method: "GET", headers: { cookie: owner.cookie }, url: `/v1/api/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: client.client_id,
    redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: RESOURCE })}` }) as unknown as Promise<Reply>;
  const open = async () => {
    const consentUrl = location(await start(pkce().challenge));
    const page = await app.inject({ method: "GET", url: consentUrl.pathname + consentUrl.search, headers: { cookie: owner.cookie } }) as unknown as Reply;
    return { page, request: consentUrl.searchParams.get("request")!, consent: /name="consent" value="([^"]+)"/.exec(page.body)![1]! };
  };
  const first = await open();
  // Jack's failure (2026-12-15): the page said `no-referrer`, so Chrome posted the form with `Origin: null`, which the
  // platform's same-origin check refuses. The page now keeps the referrer on this site only.
  assert.equal(first.page.headers["referrer-policy"], "same-origin");
  assert.doesNotMatch(first.page.body, /no-referrer/);
  const nullOrigin = await form("/v1/api/oauth/consent", { request: first.request, consent: first.consent, decision: "approve" }, { cookie: owner.cookie, origin: "null" });
  assert.equal(nullOrigin.statusCode, 403);
  assert.equal(nullOrigin.json().error, "cross_site_request", "the generic guard is unchanged");
  const otherSite = await form("/v1/api/oauth/consent", { request: first.request, consent: first.consent, decision: "approve" }, { cookie: owner.cookie, origin: "https://claude.ai" });
  assert.equal(otherSite.json().error, "cross_site_request");

  const second = await open();
  const swapped = await form("/v1/api/oauth/consent", { request: second.request, consent: first.consent, decision: "approve" }, { cookie: owner.cookie, origin: env.publicBaseUrl });
  assert.equal(swapped.statusCode, 403, "one request's consent token does not approve another");
  const approved = await form("/v1/api/oauth/consent", { request: first.request, consent: first.consent, decision: "approve" }, { cookie: owner.cookie, origin: env.publicBaseUrl });
  assert.equal(approved.statusCode, 303);
  assert.ok(location(approved).searchParams.get("code"));
});
