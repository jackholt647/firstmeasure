import { createHmac, timingSafeEqual } from "node:crypto";
import type { Obj } from "../contracts.js";
import type { AppNotification, ProviderApp } from "../provider-apps.js";
import { requestExternal } from "../transport.js";

// Meta's two provider apps (docs/architecture/meta-connections.md). One Meta app, registered by FirstMate, carries
// both: Facebook Login (Pages, the Instagram accounts linked to them, lead ads) and the Threads API, which signs in
// on its own endpoints with its own app id and secret.
//
// Neither hands out a refresh token. Facebook's code exchange gives a token for an hour or two, swapped at once for a
// 60-day one; the Page tokens read with it never expire, so posting does not depend on the person's token. Threads'
// 60-day token is renewed while it still works (`refresh`).

/** Hosts and the Graph version; tests point them at a fixture server. */
export const META_GRAPH = {
  version: "v23.0",
  facebook: "https://graph.facebook.com",
  video: "https://graph-video.facebook.com",
  threads: "https://graph.threads.net",
  dialog: "https://www.facebook.com",
};
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

async function getJson(url: URL) {
  const response = await requestExternal(url.href, { headers: { Accept: "application/json" } });
  const body = object(JSON.parse(response.body || "{}"));
  if (response.status !== 200 || typeof body.access_token !== "string") throw new Error("token");
  return body;
}

/** `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the raw body with the app secret. */
export function metaSignatureValid(raw: string, header: string, secret: string) {
  const supplied = text(header).replace(/^sha256=/, "");
  if (!secret || !/^[0-9a-f]{64}$/i.test(supplied)) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest();
  const given = Buffer.from(supplied, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Meta's `signed_request` (deauthorize and data-deletion callbacks): `<base64url signature>.<base64url JSON>`, the
 * signature HMAC-SHA256 of the encoded JSON with the app secret. Returns the person's app-scoped `user_id`, or null.
 */
export function signedRequestUser(raw: string, secret: string) {
  const signed = text(new URLSearchParams(raw).get("signed_request"));
  const [signature, payload] = signed.split(".");
  if (!secret || !signature || !payload || signed.length > 4096) return null;
  const expected = createHmac("sha256", secret).update(payload, "utf8").digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let body: Obj;
  try { body = object(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))); } catch { return null; }
  if (text(body.algorithm).toUpperCase() !== "HMAC-SHA256") return null;
  const user = text(body.user_id);
  return /^\d{1,40}$/.test(user) ? user : null;
}

/** Splits a Page webhook delivery by Page: `{ object: "page", entry: [{ id, changes: [{ field, value }] }] }`. */
export function parsePageWebhook(payload: unknown): AppNotification[] {
  const body = object(payload);
  if (body.object !== "page" || !Array.isArray(body.entry)) return [];
  const byPage = new Map<string, Obj[]>();
  for (const entry of body.entry.map(object)) {
    const page = text(entry.id);
    if (!/^\d{1,30}$/.test(page)) continue;
    for (const change of (Array.isArray(entry.changes) ? entry.changes : []).map(object)) {
      const value = object(change.value);
      if (change.field !== "leadgen" || !/^\d{1,40}$/.test(text(value.leadgen_id))) continue;
      byPage.set(page, [...(byPage.get(page) || []), { field: "leadgen", leadgenId: text(value.leadgen_id), formId: text(value.form_id), adId: text(value.ad_id), at: text(value.created_time) }]);
    }
  }
  return [...byPage].map(([account, events]) => ({ account, events }));
}

export const META_SCOPES = [
  "public_profile",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_metadata",
  "business_management",
  "instagram_basic",
  "instagram_content_publish",
  "leads_retrieval",
  "pages_manage_ads",
];

/** Facebook Login for Business: Pages, their Instagram accounts and lead ads. The Page is chosen in FirstMate. */
export const META_APP: ProviderApp = {
  id: "meta",
  name: "Meta",
  get authorizationUrl() { return `${META_GRAPH.dialog}/${META_GRAPH.version}/dialog/oauth`; },
  get tokenUrl() { return `${META_GRAPH.facebook}/${META_GRAPH.version}/oauth/access_token`; },
  tokenAuth: "body",
  pkce: false,
  scopes: META_SCOPES,
  scopeSeparator: ",",
  // With a Facebook Login for Business configuration the permissions come from it, not from `scope`.
  authorizeConfig: { config_id: ["meta_login_config_id"] },
  config: { clientId: ["meta_app_id"], clientSecret: ["meta_app_secret"], webhookSecret: ["meta_app_secret"] },
  context: [],
  accountKey: "pageId",
  // The person who signed in, read with their token after sign-in (connection.ts), for Meta's deauthorize callback.
  userKey: "metaUserId",
  deauthorization: { user: signedRequestUser },
  async exchange(token, config) {
    const url = new URL(`${META_GRAPH.facebook}/${META_GRAPH.version}/oauth/access_token`);
    for (const [k, v] of Object.entries({ grant_type: "fb_exchange_token", client_id: config.clientId, client_secret: config.clientSecret, fb_exchange_token: text(token.access_token) })) url.searchParams.set(k, v);
    const long = await getJson(url);
    return { access_token: long.access_token, expires_in: Number(long.expires_in || 60 * 86400) };
  },
  async refresh() {
    // A long-lived Facebook user token cannot be extended without the person: Page tokens keep posting meanwhile.
    return null;
  },
  webhook: {
    subscribeToken: ["meta_webhook_verify_token"],
    verify: (raw, headers, secret) => metaSignatureValid(raw, text(headers["x-hub-signature-256"]), secret),
    parse: parsePageWebhook,
  },
};

export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"];

/** The Threads API: its own sign-in, app id and secret, for one Threads profile. */
export const THREADS_APP: ProviderApp = {
  id: "threads",
  name: "Threads",
  get authorizationUrl() { return "https://threads.net/oauth/authorize"; },
  get tokenUrl() { return `${META_GRAPH.threads}/oauth/access_token`; },
  tokenAuth: "body",
  pkce: false,
  scopes: THREADS_SCOPES,
  scopeSeparator: ",",
  config: { clientId: ["threads_app_id"], clientSecret: ["threads_app_secret"] },
  context: [{ key: "threadsUserId", from: "token", param: "user_id", required: true }],
  accountKey: "threadsUserId",
  userKey: "threadsUserId",
  deauthorization: { user: signedRequestUser },
  async exchange(token, config) {
    const url = new URL(`${META_GRAPH.threads}/access_token`);
    for (const [k, v] of Object.entries({ grant_type: "th_exchange_token", client_secret: config.clientSecret, access_token: text(token.access_token) })) url.searchParams.set(k, v);
    const long = await getJson(url);
    return { access_token: long.access_token, expires_in: Number(long.expires_in || 60 * 86400) };
  },
  // Threads renews a 60-day token only while it still works, so renew a week ahead.
  renewBeforeMs: 7 * 86400_000,
  async refresh(stored) {
    const url = new URL(`${META_GRAPH.threads}/refresh_access_token`);
    url.searchParams.set("grant_type", "th_refresh_token");
    url.searchParams.set("access_token", text(stored.accessToken));
    const long = await getJson(url);
    return { access_token: long.access_token, expires_in: Number(long.expires_in || 60 * 86400) };
  },
};
