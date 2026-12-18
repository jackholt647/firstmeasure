import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, conflict, forbidden } from "../platform/errors.js";
import { db, read, save, now } from "./storage.js";
import { secrets, storeCredentials } from "./credentials.js";
import { requestExternal } from "./transport.js";
import type { Connector, Obj } from "./contracts.js";

// Provider apps (docs/architecture/provider-apps.md).
//
// Some services are reached through ONE application that FirstMate registers with the provider (an OAuth client id and
// secret, a webhook verifier) and that every organization signs in through. Each organization's sign-in yields its own
// tokens and its own **account context**: the values that say which outside account was chosen, such as QuickBooks'
// realm id, which every API call needs. Webhooks for every account arrive at one app-wide URL and name the account.
//
// This module is that shared shape, so a host adapter (QuickBooks today) declares a provider app and gets:
//   - configuration read from server config, then the environment (never from an organization);
//   - authorization with single-use state bound to the organization, the person and the connection;
//   - account context captured from the callback or the token response, stored with the connection;
//   - serialized token refresh (including providers that rotate refresh tokens) and revocation;
//   - an index from (app, outside account) to the connections that use it, so one webhook reaches each of them.
//
// Tokens stay in the connection vault (credentials.ts), encrypted and bound to the organization and connection, so a
// connection is siloed exactly like a tenant-authored one. Account context is not secret: it is kept on the index and
// handed to the adapter, never to another organization.

export type ContextField = {
  /** The name the adapter reads, e.g. `realmId`. */
  key: string;
  /** Where the provider gives it: a query parameter on the callback, or a field of the token response. */
  from: "callback" | "token";
  param: string;
  required?: boolean;
};

export type AppNotification = { account: string; events: Obj[] };

export type ProviderApp = {
  id: string;
  name: string;
  authorizationUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  /** How the client authenticates to the token endpoint. */
  tokenAuth: "basic" | "body";
  /** The parameter that names the client in the authorization URL and a `body` token request (TikTok: `client_key`). */
  clientIdParam?: string;
  /** How scopes are joined in the authorization URL (TikTok: a comma). */
  scopeSeparator?: string;
  /**
   * How a token is revoked: `json` (Intuit, the default: JSON body, Basic auth), `form` (Google: the token alone as a
   * form field), `form-basic` (X: a form with Basic auth) or `form-body` (LinkedIn, TikTok: a form naming the client).
   */
  revokeStyle?: "json" | "form" | "form-basic" | "form-body";
  pkce: boolean;
  scopes: string[];
  authorizeParams?: Record<string, string>;
  /** Server config keys, first found wins; each is also read as an upper-case environment variable. */
  config: { clientId: string[]; clientSecret: string[]; webhookSecret?: string[] };
  context: ContextField[];
  /** The context field that names the outside account in app-wide webhooks. */
  accountKey?: string;
  webhook?: {
    /** True when the raw body is authentic for this app's secret. */
    verify(raw: string, headers: Obj, secret: string): boolean;
    /** The accounts a delivery is about, each with its events. */
    parse(payload: unknown): AppNotification[];
  };
};

/** What a host adapter implements to own a kind of provider-app connection. */
export type AppConnectionConsumer = {
  app: string;
  /** Organization switch and permission that must hold for the person finishing sign-in. */
  capability: string;
  permission?: string;
  /** Scopes this kind asks for instead of the app's, so one app serves several kinds with incremental consent. */
  scopes?: string[];
  /** Refuse a sign-in whose granted scopes (the token's `scope`) leave out any of `scopes` (Google lets people untick them). */
  requireScopes?: boolean;
  /** Refuses an account the connection must not take (another company than before), before any token is kept. */
  accepts?(ctx: PlatformAuthContext, connectionId: string, context: Obj): Promise<void>;
  /** The connection exists and is the caller's organization's; the adapter checks it again here. */
  authorized(ctx: PlatformAuthContext, connectionId: string, context: Obj): Promise<Obj>;
  /** Delivered once per linked connection for an app-wide webhook naming its account. */
  notified?(org: string, connectionId: string, events: Obj[]): Promise<void>;
};

const SYSTEM_ORG = "__system__";
const STATE_KIND = "provider-app-oauth";
const ACCOUNT_KIND = "provider-app-account";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

function hmacBase64Equal(raw: string, secret: string, supplied: string) {
  if (!secret || !supplied) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest();
  let given: Buffer;
  try { given = Buffer.from(supplied, "base64"); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Intuit (QuickBooks Online). Refresh tokens rotate on every refresh and last about 100 days. */
export const INTUIT_APP: ProviderApp = {
  id: "intuit",
  name: "Intuit",
  authorizationUrl: "https://appcenter.intuit.com/connect/oauth2",
  tokenUrl: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
  revokeUrl: "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
  tokenAuth: "basic",
  pkce: false,
  scopes: ["com.intuit.quickbooks.accounting"],
  config: { clientId: ["intuit_client_id"], clientSecret: ["intuit_client_secret"], webhookSecret: ["intuit_webhook_verifier"] },
  context: [{ key: "realmId", from: "callback", param: "realmId", required: true }],
  accountKey: "realmId",
  webhook: {
    verify: (raw, headers, secret) => hmacBase64Equal(raw, secret, text(headers["intuit-signature"])),
    parse(payload) {
      // The classic shape: { eventNotifications: [{ realmId, dataChangeEvent: { entities: [...] } }] }.
      const classic = object(payload).eventNotifications;
      if (Array.isArray(classic))
        return classic.map(object).filter(n => text(n.realmId)).map(n => ({
          account: text(n.realmId),
          events: (Array.isArray(object(n.dataChangeEvent).entities) ? object(n.dataChangeEvent).entities as unknown[] : []).map(object).map((e: Obj) => ({ entity: text(e.name), id: text(e.id), operation: text(e.operation), at: text(e.lastUpdated) })),
        }));
      // CloudEvents: an array of events, each naming its account (`intuitaccountid`) and entity.
      if (Array.isArray(payload)) {
        const byAccount = new Map<string, Obj[]>();
        for (const event of payload.map(object)) {
          const account = text(event.intuitaccountid);
          if (!account) continue;
          const [, entity = "", operation = ""] = text(event.type).split(".");
          byAccount.set(account, [...(byAccount.get(account) || []), { entity, id: text(event.intuitentityid), operation, at: text(event.time) }]);
        }
        return [...byAccount].map(([account, events]) => ({ account, events }));
      }
      return [];
    },
  },
};

/**
 * Google, through the platform's Google OAuth client (the one Google Calendar uses). Each kind asks only for its own
 * scopes (`AppConnectionConsumer.scopes`) with `include_granted_scopes`, so adding one never re-asks for another.
 */
export const GOOGLE_APP: ProviderApp = {
  id: "google",
  name: "Google",
  authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
  revokeStyle: "form",
  tokenAuth: "body",
  pkce: true,
  scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email"],
  authorizeParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
  config: { clientId: ["google_calendar_client_id", "gmail_client_id"], clientSecret: ["google_calendar_client_secret", "gmail_client_secret"] },
  context: [],
};

/** LinkedIn: posts to a company Page the person administers (Community Management API). */
export const LINKEDIN_APP: ProviderApp = {
  id: "linkedin",
  name: "LinkedIn",
  authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
  tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
  revokeUrl: "https://www.linkedin.com/oauth/v2/revoke",
  revokeStyle: "form-body",
  tokenAuth: "body",
  pkce: false,
  scopes: ["w_organization_social", "r_organization_admin"],
  config: { clientId: ["linkedin_client_id"], clientSecret: ["linkedin_client_secret"] },
  context: [],
};
/** X: posts to the signed-in account. Confidential client with PKCE; refresh tokens rotate. */
export const X_APP: ProviderApp = {
  id: "x",
  name: "X",
  authorizationUrl: "https://x.com/i/oauth2/authorize",
  tokenUrl: "https://api.x.com/2/oauth2/token",
  revokeUrl: "https://api.x.com/2/oauth2/revoke",
  revokeStyle: "form-basic",
  tokenAuth: "basic",
  pkce: true,
  scopes: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"],
  config: { clientId: ["x_client_id"], clientSecret: ["x_client_secret"] },
  context: [],
};
/** TikTok: Content Posting API to the signed-in account. The client is a `client_key`; scopes are comma-separated. */
export const TIKTOK_APP: ProviderApp = {
  id: "tiktok",
  name: "TikTok",
  authorizationUrl: "https://www.tiktok.com/v2/auth/authorize/",
  tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
  revokeUrl: "https://open.tiktokapis.com/v2/oauth/revoke/",
  revokeStyle: "form-body",
  tokenAuth: "body",
  clientIdParam: "client_key",
  scopeSeparator: ",",
  pkce: false,
  scopes: ["user.info.basic", "video.publish", "video.upload"],
  config: { clientId: ["tiktok_client_key"], clientSecret: ["tiktok_client_secret"] },
  context: [{ key: "openId", from: "token", param: "open_id", required: true }],
};

export const PROVIDER_APPS: Record<string, ProviderApp> = { intuit: INTUIT_APP, google: GOOGLE_APP, linkedin: LINKEDIN_APP, x: X_APP, tiktok: TIKTOK_APP };

/** Kinds of connection that are made through a provider app, each owned by a host adapter. */
const CONSUMERS: Record<string, () => Promise<AppConnectionConsumer>> = {
  quickbooks: async () => (await import("./quickbooks/connection.js")).quickbooksConsumer,
  google_business: async () => (await import("./google-social.js")).googleSocialConsumer("google"),
  youtube: async () => (await import("./google-social.js")).googleSocialConsumer("youtube"),
  social_linkedin: async () => (await import("./social/accounts.js")).socialConsumer("linkedin"),
  social_x: async () => (await import("./social/accounts.js")).socialConsumer("x"),
  social_tiktok: async () => (await import("./social/accounts.js")).socialConsumer("tiktok"),
  google_ads: async () => (await import("./google-ads.js")).googleAdsConsumer,
};

export function providerApp(appId: string) {
  const app = PROVIDER_APPS[appId];
  if (!app) throw badRequest("provider_app", "Unknown provider app.");
  return app;
}
async function consumer(kind: string) {
  const load = CONSUMERS[kind];
  if (!load) throw badRequest("provider_app_kind", "Unknown kind of connection.");
  return load();
}

async function serverConfig(key: string) {
  const { readInternalDocument } = await import("../internal/storage.js");
  const document = await readInternalDocument("server_config", key).catch(() => null);
  const value = object(object(document?.data)).value;
  if (value !== undefined && value !== null && value !== "") return text(value);
  return text(process.env[key.toUpperCase()]);
}
async function firstConfig(keys: string[] = []) {
  for (const key of keys) { const value = await serverConfig(key); if (value) return value; }
  return "";
}
const publicOrigin = () => text(process.env.CONNECTIONS_PUBLIC_ORIGIN).replace(/\/$/, "");

export async function providerAppConfig(appId: string) {
  const app = providerApp(appId), origin = publicOrigin();
  const clientId = await firstConfig(app.config.clientId), clientSecret = await firstConfig(app.config.clientSecret);
  const redirectUri = /^https:\/\//.test(origin) ? `${origin}/v1/integrations/apps/${app.id}/oauth/callback` : "";
  return {
    clientId, clientSecret, redirectUri,
    webhookUrl: /^https:\/\//.test(origin) ? `${origin}/v1/integrations/apps/${app.id}/webhook` : "",
    configured: !!(clientId && clientSecret && redirectUri),
  };
}

/** The vault entry a provider app's tokens are kept under (its identity changes only if the app's endpoints do). */
export function appVault(app: ProviderApp): Connector {
  return { name: app.name, baseUrl: new URL(app.tokenUrl).origin, auth: { kind: "oauth2", authorizationUrl: app.authorizationUrl, tokenUrl: app.tokenUrl, scopes: app.scopes }, credentialFields: [] } as unknown as Connector;
}

// ── Authorization ─────────────────────────────────────────────────────────────

export async function beginAppAuthorization(ctx: PlatformAuthContext, kind: string, connectionId: string) {
  const owner = await consumer(kind), app = providerApp(owner.app), config = await providerAppConfig(app.id);
  if (!config.configured) throw conflict("provider_app_unconfigured", `Signing in to ${app.name} is not configured on this server yet.`);
  const state = `pa_${randomBytes(24).toString("base64url")}`, verifier = randomBytes(32).toString("base64url");
  await save(SYSTEM_ORG, STATE_KIND, state, { app: app.id, kind, org: ctx.orgId, user: ctx.userId, connection: connectionId, verifier, redirectUri: config.redirectUri, expiresAt: Date.now() + 600_000, used: false }, 0);
  const url = new URL(app.authorizationUrl);
  const params: Record<string, string> = { response_type: "code", [app.clientIdParam || "client_id"]: config.clientId, redirect_uri: config.redirectUri, scope: (owner.scopes || app.scopes).join(app.scopeSeparator ?? " "), state, ...(app.authorizeParams || {}) };
  if (app.pkce) Object.assign(params, { code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return { url: url.href };
}

/** What a callback's state belongs to, read before the session is checked against it. */
export async function authorizationTarget(appId: string, state: string) {
  const record = /^pa_[A-Za-z0-9_-]{20,64}$/.test(state) ? await read(SYSTEM_ORG, STATE_KIND, state) : null;
  if (!record || record.app !== appId) throw forbidden("oauth_state", "This sign-in expired or is already used. Start again from Settings.");
  const owner = await consumer(text(record.kind));
  return { org: text(record.org), kind: text(record.kind), capability: owner.capability, permission: owner.permission };
}

async function tokenRequest(app: ProviderApp, config: { clientId: string; clientSecret: string }, form: Record<string, string>) {
  const headers: Obj = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  const body = new URLSearchParams(form);
  if (app.tokenAuth === "basic") headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  else { body.set(app.clientIdParam || "client_id", config.clientId); body.set("client_secret", config.clientSecret); }
  return requestExternal(app.tokenUrl, { method: "POST", headers, body: body.toString() });
}

/** Finishes sign-in: exchanges the code, keeps the tokens in the connection's vault and its account context on the index. */
export async function completeAppAuthorization(ctx: PlatformAuthContext, appId: string, state: string, query: Obj) {
  const app = providerApp(appId);
  const claimed = await db().transaction(async () => {
    const record = await read(SYSTEM_ORG, STATE_KIND, state);
    if (!record || record.app !== app.id || record.org !== ctx.orgId || record.user !== ctx.userId || record.used || Number(record.expiresAt) < Date.now())
      throw forbidden("oauth_state", "This sign-in expired or is already used. Start again from Settings.");
    await save(SYSTEM_ORG, STATE_KIND, state, { ...record, used: true }, Number(record.revision));
    return record;
  }, `provider-app-oauth:${state}`);
  const owner = await consumer(text(claimed.kind));
  if (owner.permission && !hasPermission(ctx, owner.permission)) throw forbidden("provider_app_permission", "You cannot connect this account.");
  const code = text(query.code);
  if (!code) throw badRequest("oauth_code", `${app.name} did not return an authorization code.`);
  const config = await providerAppConfig(app.id);
  const response = await tokenRequest(app, config, { grant_type: "authorization_code", code, redirect_uri: text(claimed.redirectUri), ...(app.pkce ? { code_verifier: text(claimed.verifier) } : {}) });
  if (response.status !== 200) throw conflict("oauth_exchange", `${app.name} refused the sign-in. Start again from Settings.`);
  const token = object(JSON.parse(response.body));
  if (typeof token.access_token !== "string") throw conflict("oauth_exchange", `${app.name} did not return an access token.`);
  if (owner.requireScopes && owner.scopes) {
    const granted = new Set(text(token.scope).split(/\s+/).filter(Boolean));
    if (owner.scopes.some(scope => !granted.has(scope))) throw conflict("oauth_scope", `${app.name} access was not granted. Start again and allow everything it asks for.`);
  }
  const context: Obj = {};
  for (const field of app.context) {
    const value = text(field.from === "callback" ? query[field.param] : token[field.param]);
    if (!value && field.required) throw conflict("provider_app_context", `${app.name} did not say which account was chosen. Start again from Settings.`);
    if (value) context[field.key] = value.slice(0, 200);
  }
  const connectionId = text(claimed.connection);
  if (owner.accepts) await owner.accepts(ctx, connectionId, context);
  await storeCredentials(ctx.orgId, connectionId, appVault(app), tokenValues(token, {}));
  const previous = await connectionContext(ctx.orgId, app.id, connectionId);
  await linkAccount(app, ctx.orgId, text(claimed.kind), connectionId, context, previous);
  return owner.authorized(ctx, connectionId, context);
}

function tokenValues(token: Obj, existing: Obj) {
  return {
    ...existing,
    accessToken: text(token.access_token),
    // Providers that rotate refresh tokens send a new one each time; keep the old one only when none came.
    refreshToken: text(token.refresh_token) || text(existing.refreshToken),
    expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000,
    // Intuit says x_refresh_token_expires_in, TikTok refresh_expires_in, LinkedIn refresh_token_expires_in.
    ...((token.x_refresh_token_expires_in || token.refresh_expires_in || token.refresh_token_expires_in) ? { refreshExpiresAt: Date.now() + Number(token.x_refresh_token_expires_in || token.refresh_expires_in || token.refresh_token_expires_in) * 1000 } : {}),
    refreshUncertain: false,
  };
}

/** A current access token for the connection, refreshed under a lock so two workers never spend one refresh token. */
export async function appAccessToken(org: string, appId: string, connectionId: string) {
  const app = providerApp(appId), vault = appVault(app);
  const outcome = await db().transaction(async () => {
    const stored = await secrets(org, connectionId, vault);
    if (stored.accessToken && Number(stored.expiresAt) > Date.now() + 60_000) return stored;
    if (!stored.refreshToken || stored.refreshUncertain) throw conflict("oauth_reconnect", `Reconnect ${app.name} to renew authorization.`);
    // Mark the attempt first: if the process dies after the provider rotated the token, we must not reuse the old one.
    await storeCredentials(org, connectionId, vault, { ...stored, refreshUncertain: true });
    try {
      const response = await tokenRequest(app, await providerAppConfig(app.id), { grant_type: "refresh_token", refresh_token: text(stored.refreshToken) });
      const token = response.status === 200 ? object(JSON.parse(response.body)) : {};
      if (typeof token.access_token !== "string") {
        // A refused refresh (revoked or expired) is certain: reconnecting is the only way on.
        await storeCredentials(org, connectionId, vault, { ...stored, refreshUncertain: true });
        return { ...stored, refreshUncertain: true };
      }
      const updated = tokenValues(token, stored);
      await storeCredentials(org, connectionId, vault, updated);
      return updated;
    } catch {
      return { ...stored, refreshUncertain: true };
    }
  }, `provider-app-token:${org}:${connectionId}`);
  if (outcome.refreshUncertain) throw conflict("oauth_reconnect", `Reconnect ${app.name} to renew authorization.`);
  return text(outcome.accessToken);
}

/** Forgets the connection's tokens (revoking them at the provider when it can) and unlinks its account. */
export async function forgetAppConnection(org: string, appId: string, connectionId: string) {
  const app = providerApp(appId);
  const stored = await secrets(org, connectionId, appVault(app)).catch(() => null);
  if (stored && app.revokeUrl && (stored.refreshToken || stored.accessToken)) {
    const config = await providerAppConfig(app.id), token = text(stored.refreshToken || stored.accessToken), style = app.revokeStyle || "json";
    const basic = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
    const form = new URLSearchParams({ token, ...(style === "form-body" ? { [app.clientIdParam || "client_id"]: config.clientId, client_secret: config.clientSecret } : {}) }).toString();
    await requestExternal(app.revokeUrl, style === "json"
      ? { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: basic }, body: JSON.stringify({ token }) }
      : { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...(style === "form-basic" ? { Authorization: basic } : {}) }, body: form }).catch(() => undefined);
  }
  await db().prepare("DELETE FROM integration_secrets WHERE organization_id=? AND connection_id=?").run(org, connectionId);
  const previous = await connectionContext(org, app.id, connectionId);
  if (previous) await unlinkAccount(app, org, connectionId, previous);
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(org, "provider-app-context", `${app.id}:${connectionId}`);
}

// ── Account context and the account index ─────────────────────────────────────

/** The account context stored for one of an organization's connections, or null. */
export async function connectionContext(org: string, appId: string, connectionId: string): Promise<Obj | null> {
  const row = await read(org, "provider-app-context", `${appId}:${connectionId}`);
  if (!row) return null;
  const { id: _id, revision: _revision, ...context } = row;
  return object(context.values);
}

/** Saves the account the person chose after sign-in (a location, a channel) as the connection's context. */
export async function saveConnectionContext(org: string, appId: string, kind: string, connectionId: string, context: Obj) {
  const app = providerApp(appId);
  await linkAccount(app, org, kind, connectionId, context, await connectionContext(org, app.id, connectionId));
}

async function linkAccount(app: ProviderApp, org: string, kind: string, connectionId: string, context: Obj, previous: Obj | null) {
  if (previous) await unlinkAccount(app, org, connectionId, previous);
  const current = await read(org, "provider-app-context", `${app.id}:${connectionId}`);
  await save(org, "provider-app-context", `${app.id}:${connectionId}`, { kind, values: context, linkedAt: now() }, current ? Number(current.revision) : 0);
  const account = app.accountKey ? text(context[app.accountKey]) : "";
  if (!account) return;
  await db().transaction(async () => {
    const key = `${app.id}:${account}`, row = await read(SYSTEM_ORG, ACCOUNT_KIND, key);
    const links = (Array.isArray(row?.links) ? row!.links : []).filter((l: Obj) => !(l.org === org && l.connection === connectionId));
    await save(SYSTEM_ORG, ACCOUNT_KIND, key, { app: app.id, account, links: [...links, { org, kind, connection: connectionId }] }, row ? Number(row.revision) : 0);
  }, `provider-app-account:${app.id}:${account}`);
}
async function unlinkAccount(app: ProviderApp, org: string, connectionId: string, previous: Obj) {
  const account = app.accountKey ? text(previous[app.accountKey]) : "";
  if (!account) return;
  await db().transaction(async () => {
    const key = `${app.id}:${account}`, row = await read(SYSTEM_ORG, ACCOUNT_KIND, key);
    if (!row) return;
    const links = (Array.isArray(row.links) ? row.links : []).filter((l: Obj) => !(l.org === org && l.connection === connectionId));
    if (links.length) await save(SYSTEM_ORG, ACCOUNT_KIND, key, { ...row, links }, Number(row.revision));
    else await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(SYSTEM_ORG, ACCOUNT_KIND, key);
  }, `provider-app-account:${app.id}:${account}`);
}

/** The connections, in any organization, linked to one outside account. Used only to deliver that account's webhooks. */
async function linkedConnections(appId: string, account: string) {
  const row = await read(SYSTEM_ORG, ACCOUNT_KIND, `${appId}:${account}`);
  return (Array.isArray(row?.links) ? row!.links : []).map(object);
}

// ── App-wide webhooks ─────────────────────────────────────────────────────────

/**
 * One URL per app. The delivery is verified with the app's secret, split by the account each part names, and handed to
 * the adapter once per connection linked to that account. An unknown account is acknowledged and dropped, so the
 * provider does not retry it; nothing in a delivery can reach a connection whose account it does not name.
 */
export async function receiveAppWebhook(appId: string, raw: string, headers: Obj) {
  const app = PROVIDER_APPS[appId];
  if (!app?.webhook) throw forbidden("webhook_unavailable", "Webhook unavailable.");
  const secret = await firstConfig(app.config.webhookSecret);
  if (!secret || !app.webhook.verify(raw, headers, secret)) throw forbidden("webhook_signature", "Webhook signature is invalid.");
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { throw badRequest("webhook_payload", "Expected a JSON event."); }
  let delivered = 0;
  for (const notification of app.webhook.parse(payload)) {
    for (const link of await linkedConnections(app.id, notification.account)) {
      const org = text(link.org), kind = text(link.kind), connectionId = text(link.connection);
      const owner = await consumer(kind).catch(() => null);
      if (!owner?.notified || !(await isCapabilityEnabled(org, owner.capability).catch(() => false))) continue;
      // The connection must still name this account: a stale index entry never delivers.
      const context = await connectionContext(org, app.id, connectionId);
      if (!context || !app.accountKey || text(context[app.accountKey]) !== notification.account) continue;
      await owner.notified(org, connectionId, notification.events).catch(() => undefined);
      delivered++;
    }
  }
  return { received: true, delivered };
}
