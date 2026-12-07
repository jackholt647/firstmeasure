import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { backgroundAuthContext, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { runPlatformTask } from "../platform/worker_tasks.js";
import { importLead, recordLeadRejection, leadDeliveryRecord, type ImportedLead } from "../leads/intake.js";
import { authorizeLeadImport } from "./lead-intake.js";
import { db, id as newId, list, read, save, now } from "./storage.js";
import { secrets, storeCredentials } from "./credentials.js";
import { requestExternal } from "./transport.js";
import type { Connector, Obj } from "./contracts.js";
import { SAMPLE_CONVERSATIONS, SAMPLE_CUSTOMER_ID, SAMPLE_LEADS, sampleRecording } from "./google-lsa-fixtures.js";

// Google Local Services Ads leads, imported through the Google Ads API (docs/architecture/lead-import.md,
// "Google Local Services Ads"). Each organization connects its own Google Ads account (or its agency's
// manager account) with OAuth, on the platform's Google OAuth client. The platform worker polls each
// account with a cursor; every lead enters through importLead → receiveLead, so the delivery ledger makes
// each lead arrive once. Conversations become `lead.conversation` events on the lead's project, and a call
// recording is fetched on the server and kept in the project's library, where an `audio` field plays it.
//
// This is a host adapter rather than a tenant-authored connector: the Google Ads API needs the platform's
// OAuth client and Google Ads API access, a GAQL search, and binary recordings kept as project media.

export const GOOGLE_LSA_KIND = "google-lsa";
export const GOOGLE_LSA_PROVIDER = "google_lsa";
export const RECORDING_FIELD = "lead_call_recordings";
const OAUTH_KIND = "google-lsa-oauth";
const CONVERSATION_KIND = "google-lsa-conversation";
const FEEDBACK_KIND = "google-lsa-feedback";
const SYSTEM_ORG = "__system__";
const SCOPE = "https://www.googleapis.com/auth/adwords";
const ADS_ORIGIN = "https://googleads.googleapis.com";
const DEFAULT_API_VERSION = "v26";
const LEAD_BATCH = 50, CONVERSATION_BATCH = 200, RECORDING_ATTEMPTS = 6;

// The vault's identity for these tokens (credentials.ts binds stored values to a definition).
const VAULT: Connector = { name: "Google Local Services Ads", baseUrl: ADS_ORIGIN, auth: { kind: "oauth2", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: [SCOPE] }, credentialFields: [] } as unknown as Connector;

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const digits = (value: unknown) => text(value).replace(/\D/g, "");

// ── Platform configuration ────────────────────────────────────────────────────

async function serverConfig(key: string) {
  const { readInternalDocument } = await import("../internal/storage.js");
  const document = await readInternalDocument("server_config", key).catch(() => null);
  const value = object(object(document?.data)).value;
  if (value !== undefined && value !== null && value !== "") return text(value);
  return text(process.env[key.toUpperCase()]);
}
/** The platform's Google OAuth client (shared with Gmail unless a Google Ads one is configured), and optional API access values. */
export async function googleLsaConfig() {
  const clientId = await serverConfig("google_ads_client_id") || await serverConfig("gmail_client_id");
  const clientSecret = await serverConfig("google_ads_client_secret") || await serverConfig("gmail_client_secret");
  const developerToken = await serverConfig("google_ads_developer_token");
  const apiVersion = (await serverConfig("google_ads_api_version")) || DEFAULT_API_VERSION;
  const origin = text(process.env.CONNECTIONS_PUBLIC_ORIGIN).replace(/\/$/, "");
  return {
    clientId, clientSecret, developerToken, apiVersion: /^v\d{2}$/.test(apiVersion) ? apiVersion : DEFAULT_API_VERSION,
    redirectUri: /^https:\/\//.test(origin) ? `${origin}/v1/integrations/google-lsa/oauth/callback` : "",
    oauthConfigured: !!(clientId && clientSecret && /^https:\/\//.test(origin))
  };
}
/** Sample accounts read recorded fixtures; they exist for development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.GOOGLE_LSA_SAMPLES === "1";
}

// ── Accounts ─────────────────────────────────────────────────────────────────

const feedbackAnswer = z.enum(["VERY_SATISFIED", "SATISFIED", "NEUTRAL", "DISSATISFIED", "VERY_DISSATISFIED"]);
const satisfiedReason = z.enum(["BOOKED_CUSTOMER", "LIKELY_BOOKED_CUSTOMER", "SERVICE_RELATED", "HIGH_VALUE_SERVICE", "OTHER_SATISFIED_REASON"]);
const dissatisfiedReason = z.enum(["GEO_MISMATCH", "JOB_TYPE_MISMATCH", "NOT_READY_TO_BOOK", "SPAM", "DUPLICATE", "SOLICITATION", "OTHER_DISSATISFIED_REASON"]);
const outcomeFeedback = z.object({ answer: feedbackAnswer, reason: z.union([satisfiedReason, dissatisfiedReason]).optional(), comment: z.string().trim().max(500).optional() }).strict();
const settingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  branchId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().max(20).optional(),
  loginCustomerId: z.string().trim().max(20).optional(),
  enabled: z.boolean().optional(),
  backfillDays: z.number().int().min(0).max(90).optional(),
  pollMinutes: z.number().int().min(2).max(1440).optional(),
  notificationRoleIds: z.array(z.string().max(120)).max(50).optional(),
  feedback: z.object({ enabled: z.boolean(), won: outcomeFeedback.optional(), lost: outcomeFeedback.optional() }).strict().optional(),
  expectedRevision: z.number().int().optional()
}).strict();
const DEFAULT_FEEDBACK = { enabled: false, won: { answer: "VERY_SATISFIED", reason: "BOOKED_CUSTOMER" }, lost: { answer: "DISSATISFIED", reason: "NOT_READY_TO_BOOK" } };

/** What Settings sees: no tokens, no cursors' internals. */
export function publicAccount(account: Obj) {
  return {
    id: account.id, revision: account.revision, name: account.name, mode: account.mode, status: account.status,
    branchId: account.branchId, customerId: account.customerId || "", loginCustomerId: account.loginCustomerId || "",
    accessibleCustomers: Array.isArray(account.accessibleCustomers) ? account.accessibleCustomers : [],
    enabled: account.enabled === true, backfillDays: account.backfillDays, pollMinutes: account.pollMinutes,
    notificationRoleIds: account.notificationRoleIds || [], feedback: { ...DEFAULT_FEEDBACK, ...object(account.feedback) },
    lastPollAt: account.lastPollAt || "", nextPollAt: account.nextPollAt || "", lastError: account.lastError || "",
    leadCursor: account.leadCursor || "", counts: object(account.counts), connectedAt: account.connectedAt || "", connectedBy: account.owner || ""
  };
}
export async function listAccounts(ctx: PlatformAuthContext) {
  return (await list(ctx.orgId, GOOGLE_LSA_KIND)).filter(a => a.status !== "disconnected").map(publicAccount);
}
async function account(org: string, key: string) {
  const found = await read(org, GOOGLE_LSA_KIND, key);
  if (!found || found.status === "disconnected") throw notFound("google_lsa_missing", "This Google Local Services connection no longer exists.");
  return found;
}

/** The organization's source catalog gets "Google LSA" once, when an account is connected (crm/sources.ts). */
async function ensureCatalogSource(org: string) {
  const sources = await import("../crm/sources.js");
  const catalog = await sources.readSourceCatalog(org);
  if (catalog.sources.some(s => s.id === "google_lsa" || JSON.stringify(s.rules).includes(GOOGLE_LSA_PROVIDER))) return;
  await sources.saveSourceCatalog(org, { ...catalog, sources: [...catalog.sources, { id: "google_lsa", label: "Google LSA", parent_id: "", channel: "paid", active: true, position: catalog.sources.length, rules: { match: "all", rules: [{ field: "lead_source.provider", operator: "equals", value: GOOGLE_LSA_PROVIDER }] } }] });
}

export async function connectAccount(ctx: PlatformAuthContext, raw: unknown) {
  const input = z.object({ mode: z.enum(["google", "sample"]).default("google"), branchId: z.string().trim().min(1).max(120).default("default"), name: z.string().trim().max(120).optional(), backfillDays: z.number().int().min(0).max(90).default(7) }).strict().parse(raw ?? {});
  await authorizeLeadImport(ctx, input.branchId);
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden("google_lsa_samples", "Sample Google LSA accounts are for development hosts.");
  const config = await googleLsaConfig();
  if (input.mode === "google" && !config.oauthConfigured) throw conflict("google_lsa_unconfigured", "Google sign-in for Local Services Ads is not configured on this server yet.");
  // One sample account per branch: trying again (a second click while the first import runs) is the same account,
  // never a second one that imports the same sample leads as new projects (GP-585).
  if (input.mode === "sample") {
    const existing = (await list(ctx.orgId, GOOGLE_LSA_KIND)).find(a => a.mode === "sample" && a.status !== "disconnected" && text(a.branchId) === input.branchId);
    if (existing) return { account: publicAccount(existing) };
  }
  const key = newId("lsa"), time = now();
  const base = {
    name: input.name || (input.mode === "sample" ? "Google LSA (sample data)" : "Google Local Services Ads"), mode: input.mode, owner: ctx.userId, branchId: input.branchId,
    backfillDays: input.backfillDays, pollMinutes: 5, enabled: input.mode === "sample", feedback: DEFAULT_FEEDBACK, counts: {}, connectedAt: time,
    status: input.mode === "sample" ? "active" : "authorizing", customerId: input.mode === "sample" ? SAMPLE_CUSTOMER_ID : "", loginCustomerId: "",
    accessibleCustomers: input.mode === "sample" ? [{ id: SAMPLE_CUSTOMER_ID, name: "Sample roofing company", manager: false }] : [], nextPollAt: time
  };
  const saved = await save(ctx.orgId, GOOGLE_LSA_KIND, key, base, 0);
  await ensureCatalogSource(ctx.orgId);
  return { account: publicAccount(saved), ...(input.mode === "google" ? { authorizeUrl: (await beginAuthorization(ctx, key)).url } : {}) };
}

export async function updateAccount(ctx: PlatformAuthContext, key: string, raw: unknown) {
  const input = settingsSchema.parse(raw ?? {});
  const current = await account(ctx.orgId, key);
  if (input.branchId) await authorizeLeadImport(ctx, input.branchId);
  const customerId = input.customerId !== undefined ? digits(input.customerId) : text(current.customerId);
  const loginCustomerId = input.loginCustomerId !== undefined ? digits(input.loginCustomerId) : text(current.loginCustomerId);
  if (current.mode === "google" && input.customerId !== undefined && customerId && Array.isArray(current.accessibleCustomers) && current.accessibleCustomers.length
    && !current.accessibleCustomers.some(c => text(object(c).id) === customerId) && !loginCustomerId)
    throw badRequest("google_lsa_customer", "Choose an account this Google sign-in can reach, or name the manager account it is under.");
  const enabled = input.enabled ?? current.enabled === true;
  if (enabled && !customerId) throw badRequest("google_lsa_customer", "Choose the Google Ads account to import leads from.");
  const feedback = input.feedback ? { ...DEFAULT_FEEDBACK, ...object(current.feedback), ...input.feedback } : current.feedback;
  // Feedback covers outcomes from the moment it is turned on, never older wins and losses.
  const feedbackCursor = input.feedback?.enabled && !object(current.feedback).enabled ? now() : current.feedbackCursor;
  const next = {
    ...current, ...(input.name ? { name: input.name } : {}), ...(input.branchId ? { branchId: input.branchId } : {}),
    customerId, loginCustomerId, enabled, backfillDays: input.backfillDays ?? current.backfillDays, pollMinutes: input.pollMinutes ?? current.pollMinutes,
    notificationRoleIds: input.notificationRoleIds ?? current.notificationRoleIds, feedback, feedbackCursor,
    status: current.status === "choose_account" && customerId ? "active" : current.status, nextPollAt: enabled ? now() : current.nextPollAt,
    // A different account starts its own window.
    ...(customerId !== text(current.customerId) ? { leadCursor: "", conversationCursor: "" } : {})
  };
  delete (next as Obj).id; delete (next as Obj).revision;
  return publicAccount(await save(ctx.orgId, GOOGLE_LSA_KIND, key, next, input.expectedRevision ?? Number(current.revision)));
}

export async function disconnectAccount(ctx: PlatformAuthContext, key: string) {
  const current = await account(ctx.orgId, key);
  await db().prepare("DELETE FROM integration_secrets WHERE organization_id=? AND connection_id=?").run(ctx.orgId, key);
  const { id: _id, revision, ...rest } = current;
  await save(ctx.orgId, GOOGLE_LSA_KIND, key, { ...rest, status: "disconnected", enabled: false, disconnectedAt: now(), disconnectedBy: ctx.userId }, Number(revision));
  return { disconnected: true };
}

// ── OAuth (platform client, PKCE, single-use state bound to the user) ──────────

export async function beginAuthorization(ctx: PlatformAuthContext, key: string) {
  const current = await account(ctx.orgId, key);
  if (current.mode !== "google") throw conflict("google_lsa_sample", "Sample accounts do not sign in to Google.");
  const config = await googleLsaConfig();
  if (!config.oauthConfigured) throw conflict("google_lsa_unconfigured", "Google sign-in for Local Services Ads is not configured on this server yet.");
  const state = `lsa_${randomBytes(24).toString("base64url")}`, verifier = randomBytes(32).toString("base64url");
  // One redirect URI for every organization: the state record says whose authorization this is.
  await save(SYSTEM_ORG, OAUTH_KIND, state, { org: ctx.orgId, user: ctx.userId, account: key, verifier, redirectUri: config.redirectUri, expiresAt: Date.now() + 600_000, used: false }, 0);
  const url = new URL(VAULT.auth.authorizationUrl!);
  for (const [name, value] of Object.entries({ response_type: "code", client_id: config.clientId, redirect_uri: config.redirectUri, scope: SCOPE, state, access_type: "offline", prompt: "consent", include_granted_scopes: "true", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })) url.searchParams.set(name, value);
  return { url: url.href };
}

/** The organization a callback state belongs to, before the session is checked against it. */
export async function authorizationOrganization(state: string) {
  const record = /^lsa_[A-Za-z0-9_-]{20,64}$/.test(state) ? await read(SYSTEM_ORG, OAUTH_KIND, state) : null;
  if (!record) throw forbidden("oauth_state", "This Google authorization expired or is already used. Start again from Settings.");
  return text(record.org);
}

export async function completeAuthorization(ctx: PlatformAuthContext, state: string, code: string) {
  const claimed = await db().transaction(async () => {
    const record = await read(SYSTEM_ORG, OAUTH_KIND, state);
    if (!record || record.org !== ctx.orgId || record.user !== ctx.userId || record.used || Number(record.expiresAt) < Date.now()) throw forbidden("oauth_state", "This Google authorization expired or is already used. Start again from Settings.");
    await save(SYSTEM_ORG, OAUTH_KIND, state, { ...record, used: true }, Number(record.revision));
    return record;
  }, `lsa-oauth:${state}`);
  if (!code) throw badRequest("oauth_code", "Google did not return an authorization code.");
  const config = await googleLsaConfig();
  const response = await requestExternal(VAULT.auth.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: text(claimed.redirectUri), code_verifier: text(claimed.verifier), client_id: config.clientId, client_secret: config.clientSecret }).toString() });
  if (response.status !== 200) throw conflict("oauth_exchange", "Google refused the authorization. Start again from Settings.");
  const token = object(JSON.parse(response.body));
  if (typeof token.access_token !== "string") throw conflict("oauth_exchange", "Google did not return an access token.");
  if (!text(token.scope).split(/\s+/).includes(SCOPE)) throw conflict("oauth_scope", "Google Ads access was not granted. Start again and allow access to Google Ads.");
  const key = text(claimed.account);
  await storeCredentials(ctx.orgId, key, VAULT, { accessToken: token.access_token, refreshToken: text(token.refresh_token), expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
  const current = await account(ctx.orgId, key);
  let accessible: Obj[] = [], lastError = "";
  try { accessible = await googleClient(ctx.orgId, { ...current }).accessibleCustomers(); }
  catch (error) { lastError = safeMessage(error); }
  const single = accessible.length === 1 && !accessible[0]!.manager ? text(accessible[0]!.id) : "";
  const { id: _id, revision, ...rest } = current;
  return publicAccount(await save(ctx.orgId, GOOGLE_LSA_KIND, key, { ...rest, accessibleCustomers: accessible, owner: ctx.userId, authorizedAt: now(), lastError,
    customerId: text(current.customerId) || single, status: text(current.customerId) || single ? "active" : "choose_account", enabled: !!(text(current.customerId) || single), nextPollAt: now() }, Number(revision)));
}

// ── Google Ads API client ─────────────────────────────────────────────────────

class GoogleAdsError extends Error {
  constructor(public status: number, public reason: string) { super(`Google Ads API ${status}${reason ? ` ${reason}` : ""}`); }
}
/** A message for Settings: the provider status and error code only, never provider bodies or lead data. */
function safeMessage(error: unknown) {
  if (error instanceof GoogleAdsError) {
    if (error.reason.includes("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") || error.reason.includes("DEVELOPER_TOKEN"))
      return "Our Google Ads API access is not approved for live accounts yet. FirstMate support is on it.";
    if (error.status === 401 || error.reason.includes("UNAUTHENTICATED")) return "Google sign-in expired. Reconnect this account.";
    if (error.status === 403) return `Google refused access (${error.reason || "permission denied"}). Check that this sign-in can reach the account.`;
    return error.message;
  }
  const code = text(object(error).code);
  if (code === "oauth_reconnect") return "Google sign-in expired. Reconnect this account.";
  return error instanceof Error ? error.message.slice(0, 300) : "The import failed.";
}
function googleReason(status: number, body: string) {
  try {
    const error = object(object(JSON.parse(body)).error);
    const codes = (Array.isArray(error.details) ? error.details : []).flatMap(d => Array.isArray(object(d).errors) ? object(d).errors as unknown[] : [])
      .map(e => Object.entries(object(object(e).errorCode)).map(([k, v]) => `${k}.${text(v)}`).join(",")).filter(Boolean);
    return [text(error.status), ...codes].filter(Boolean).join(" ").slice(0, 200);
  } catch { return status >= 500 ? "server error" : ""; }
}

export type LsaClient = {
  search(query: string): Promise<Obj[]>;
  accessibleCustomers(): Promise<Obj[]>;
  recording(url: string): Promise<{ bytes: Buffer; contentType: string }>;
  feedback(resourceName: string, body: Obj): Promise<Obj>;
};

async function accessToken(org: string, key: string) {
  return db().transaction(async () => {
    const stored = await secrets(org, key, VAULT);
    if (Number(stored.expiresAt) > Date.now() + 60_000 && stored.accessToken) return text(stored.accessToken);
    if (!stored.refreshToken) throw conflict("oauth_reconnect", "Reconnect this Google account.");
    const config = await googleLsaConfig();
    const response = await requestExternal(VAULT.auth.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: text(stored.refreshToken), client_id: config.clientId, client_secret: config.clientSecret }).toString() });
    if (response.status !== 200) throw conflict("oauth_reconnect", "Reconnect this Google account.");
    const token = object(JSON.parse(response.body));
    if (typeof token.access_token !== "string") throw conflict("oauth_reconnect", "Reconnect this Google account.");
    await storeCredentials(org, key, VAULT, { ...stored, accessToken: token.access_token, refreshToken: text(token.refresh_token) || stored.refreshToken, expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
    return token.access_token as string;
  }, `lsa-token:${org}:${key}`);
}

/** Google-hosted addresses get the account's token; anything else is fetched without it. */
function googleHost(url: string) {
  try { const host = new URL(url).hostname; return new URL(url).protocol === "https:" && /(^|\.)(google\.com|googleapis\.com|googleusercontent\.com)$/.test(host); } catch { return false; }
}

export function googleClient(org: string, acct: Obj): LsaClient {
  const key = text(acct.id);
  const headers = async () => {
    const config = await googleLsaConfig();
    return { Authorization: `Bearer ${await accessToken(org, key)}`, "Content-Type": "application/json",
      ...(config.developerToken ? { "developer-token": config.developerToken } : {}), ...(digits(acct.loginCustomerId) ? { "login-customer-id": digits(acct.loginCustomerId) } : {}) };
  };
  const call = async (path: string, method: string, body?: Obj) => {
    const config = await googleLsaConfig();
    const response = await requestExternal(`${ADS_ORIGIN}/${config.apiVersion}/${path}`, { method, headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 25_000_000 });
    if (response.status !== 200) throw new GoogleAdsError(response.status, googleReason(response.status, response.body));
    return object(JSON.parse(response.body || "{}"));
  };
  return {
    async search(query) {
      const rows: Obj[] = []; let pageToken = "";
      for (let page = 0; page < 20; page++) {
        const result = await call(`customers/${digits(acct.customerId)}/googleAds:search`, "POST", { query, ...(pageToken ? { pageToken } : {}) });
        rows.push(...(Array.isArray(result.results) ? result.results.map(object) : []));
        pageToken = text(result.nextPageToken);
        if (!pageToken) break;
      }
      return rows;
    },
    async accessibleCustomers() {
      const names = (await call("customers:listAccessibleCustomers", "GET")).resourceNames;
      const ids = (Array.isArray(names) ? names : []).map(n => digits(text(n).split("/").pop())).filter(Boolean).slice(0, 50);
      const out: Obj[] = [];
      for (const id of ids) {
        try {
          const row = object((await googleClient(org, { ...acct, customerId: id, loginCustomerId: "" }).search("SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1"))[0]);
          out.push({ id, name: text(object(row.customer).descriptiveName), manager: object(row.customer).manager === true });
        } catch { out.push({ id, name: "", manager: false }); }
      }
      return out;
    },
    async recording(url) {
      const { safeFetch } = await import("../platform/security/safe-fetch.js");
      const { AUDIO_MAX_BYTES } = await import("../custom_fields/audio-import.js");
      // Whether Google's recording URL needs the account's token is not documented; send it only to Google hosts
      // (safeFetch also drops it on a redirect to another origin).
      const auth: Record<string, string> = googleHost(url) ? { Authorization: (await headers()).Authorization } : {};
      const fetched = await safeFetch(url, { accept: ["audio/"], maxBytes: AUDIO_MAX_BYTES, timeoutMs: 30_000, headers: auth });
      if (fetched.status !== 200) throw new GoogleAdsError(fetched.status, "recording");
      return { bytes: fetched.body, contentType: fetched.contentType };
    },
    async feedback(resourceName, body) {
      if (!/^customers\/\d+\/localServicesLeads\/\d+$/.test(resourceName)) throw badRequest("google_lsa_lead", "Unknown Google lead.");
      return call(`${resourceName}:provideLeadFeedback`, "POST", body);
    }
  };
}

/** Recorded fixtures in the REST shape, filtered by the query's `>=` window like Google would. */
export function sampleClient(acct: Obj): LsaClient {
  const base = Date.parse(text(acct.connectedAt)) || Date.now();
  const at = (minutesAgo: number) => googleDateTime(new Date(base - minutesAgo * 60_000));
  const since = (query: string) => /(?:creation_date_time|event_date_time)\s*>=\s*'([^']+)'/.exec(query)?.[1] || "";
  return {
    async search(query) {
      const from = since(query);
      if (/FROM\s+local_services_lead_conversation\b/.test(query))
        return SAMPLE_CONVERSATIONS.map(c => ({ localServicesLeadConversation: { ...c.conversation, id: c.id, resourceName: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeadConversations/${c.id}`, lead: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeads/${c.leadId}`, eventDateTime: at(c.minutesAgo) } }))
          .filter(r => text(r.localServicesLeadConversation.eventDateTime) >= from);
      if (/FROM\s+local_services_lead\b/.test(query))
        return SAMPLE_LEADS.map(l => ({ localServicesLead: { ...l.lead, id: l.id, resourceName: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeads/${l.id}`, campaign: `customers/${SAMPLE_CUSTOMER_ID}/campaigns/5550001`, creationDateTime: at(l.minutesAgo) } }))
          .filter(r => text(r.localServicesLead.creationDateTime) >= from);
      return [];
    },
    async accessibleCustomers() { return [{ id: SAMPLE_CUSTOMER_ID, name: "Sample roofing company", manager: false }]; },
    async recording(url) {
      if (!/^https:\/\/lsa-sample\.invalid\/recordings\/\d+\.wav$/.test(url)) throw new GoogleAdsError(404, "recording");
      return { bytes: sampleRecording(), contentType: "audio/wav" };
    },
    async feedback() { return { creditIssuanceDecision: "UNKNOWN", sample: true }; }
  };
}
let clientOverride: ((org: string, acct: Obj) => LsaClient) | null = null;
/** Tests substitute a recorded client. */
export function setGoogleLsaClientForTests(factory: ((org: string, acct: Obj) => LsaClient) | null) { clientOverride = factory; }
function clientFor(org: string, acct: Obj) {
  return clientOverride ? clientOverride(org, acct) : acct.mode === "sample" ? sampleClient(acct) : googleClient(org, acct);
}

// ── Mapping ──────────────────────────────────────────────────────────────────

/** Google's "YYYY-MM-DD HH:MM:SS" (the account's time zone; the window overlaps, so a few hours either way only re-reads). */
export function googleDateTime(date: Date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}
const LEAD_TYPES: Record<string, string> = { PHONE_CALL: "call", MESSAGE: "message", BOOKING: "booking", COUPON: "coupon" };
const words = (value: unknown) => text(value).replace(/^xcat:/, "").replace(/^service_area_business_/, "").replace(/_/g, " ");

export function mapLead(row: Obj, acct: Obj): { skip: true; leadId: string; reason: string } | { skip: false; leadId: string; lead: ImportedLead } {
  const lead = object(row.localServicesLead), leadId = digits(lead.id) || digits(text(lead.resourceName).split("/").pop());
  const contact = object(lead.contactDetails);
  const name = text(contact.consumerName).slice(0, 300), phone = text(contact.phoneNumber).slice(0, 80), extension = text(contact.phoneNumberExtension).slice(0, 20);
  if (text(lead.leadStatus) === "WIPED_OUT" || (!name && !phone)) return { skip: true, leadId, reason: "Google removed this lead's contact details (wiped out), so there is nothing to import." };
  const type = LEAD_TYPES[text(lead.leadType)] || "lead";
  // A number with an extension is a Google tracking number shared by many callers: it never identifies the
  // customer, so it stays on the lead's source and is not given to contact matching.
  const tracking = !!extension;
  const service = words(lead.serviceId), category = words(lead.categoryId);
  return { skip: false, leadId, lead: {
    external_id: leadId, source_id: `google-lsa:${text(acct.id)}`, branch_id: text(acct.branchId) || "default", source_kind: "connection_lead",
    connection_id: text(acct.id), provider: GOOGLE_LSA_PROVIDER,
    title: name || (tracking ? "Google LSA caller" : phone) || "Google LSA lead",
    summary: [`Google Local Services ${type}`, service && `for ${service}`, category && `(${category})`].filter(Boolean).join(" ") + (text(object(lead.note).description) ? `. Note: ${text(object(lead.note).description).slice(0, 2000)}` : "") + (tracking ? `. Tracking number ${phone} ext. ${extension}.` : ""),
    // With no name and only a tracking number, the contact is named for where it came from.
    contacts: [{ name: name || (tracking ? "Google LSA caller" : ""), email: "", phones: !tracking && phone ? [phone] : [] }],
    provider_fields: {
      customer_id: digits(acct.customerId), resource_name: text(lead.resourceName), lead_type: text(lead.leadType), lead_status: text(lead.leadStatus),
      category_id: text(lead.categoryId), service_id: text(lead.serviceId), lead_charged: lead.leadCharged === true, credit_state: text(object(lead.creditDetails).creditState),
      campaign: text(lead.campaign), locale: text(lead.locale), created_at_google: text(lead.creationDateTime), feedback_submitted: lead.leadFeedbackSubmitted === true,
      ...(tracking ? { tracking_number: phone, tracking_extension: extension } : {})
    },
    lead_source: { channel: "paid", lead_type: type, google_lead_id: leadId },
    ...(Array.isArray(acct.notificationRoleIds) && acct.notificationRoleIds.length ? { notification_target_role_ids: acct.notificationRoleIds.map(text) } : {})
  } };
}

function conversationFields(row: Obj) {
  const c = object(row.localServicesLeadConversation);
  const call = object(c.phoneCallDetails), message = object(c.messageDetails);
  return {
    id: digits(c.id) || digits(text(c.resourceName).split("/").pop()), leadId: digits(text(c.lead).split("/").pop()),
    channel: text(c.conversationChannel), participant: text(c.participantType), at: text(c.eventDateTime),
    durationSeconds: Math.round(Number(call.callDurationMillis || 0) / 1000), recordingUrl: text(call.callRecordingUrl),
    text: text(message.text).slice(0, 4000), attachments: (Array.isArray(message.attachmentUrls) ? message.attachmentUrls : []).length
  };
}

// ── Import ───────────────────────────────────────────────────────────────────

const LEAD_QUERY = (since: string) => `SELECT local_services_lead.resource_name, local_services_lead.id, local_services_lead.lead_type, local_services_lead.category_id, local_services_lead.service_id, local_services_lead.contact_details, local_services_lead.lead_status, local_services_lead.creation_date_time, local_services_lead.locale, local_services_lead.lead_charged, local_services_lead.credit_details.credit_state, local_services_lead.lead_feedback_submitted, local_services_lead.note.description, local_services_lead.campaign FROM local_services_lead WHERE local_services_lead.creation_date_time >= '${since}' ORDER BY local_services_lead.creation_date_time ASC LIMIT ${LEAD_BATCH}`;
const CONVERSATION_QUERY = (since: string) => `SELECT local_services_lead_conversation.resource_name, local_services_lead_conversation.id, local_services_lead_conversation.conversation_channel, local_services_lead_conversation.participant_type, local_services_lead_conversation.lead, local_services_lead_conversation.event_date_time, local_services_lead_conversation.phone_call_details.call_duration_millis, local_services_lead_conversation.phone_call_details.call_recording_url, local_services_lead_conversation.message_details.text, local_services_lead_conversation.message_details.attachment_urls FROM local_services_lead_conversation WHERE local_services_lead_conversation.event_date_time >= '${since}' ORDER BY local_services_lead_conversation.event_date_time ASC LIMIT ${CONVERSATION_BATCH}`;
const safeDate = (value: string) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value : "";

async function saveAccount(org: string, key: string, patch: Obj) {
  return db().transaction(async () => {
    const current = await read(org, GOOGLE_LSA_KIND, key);
    if (!current) return null;
    const { id: _id, revision, ...rest } = current;
    return save(org, GOOGLE_LSA_KIND, key, { ...rest, ...patch, counts: { ...object(rest.counts), ...object(patch.counts) } }, Number(revision));
  }, `${org}:${GOOGLE_LSA_KIND}:${key}`);
}

async function projectForLead(org: string, acct: Obj, leadId: string) {
  const delivery = await leadDeliveryRecord(org, `google-lsa:${text(acct.id)}`, leadId);
  return delivery?.state === "imported" ? text(delivery.project_id) : "";
}

/** Keeps a call's recording in the lead's project library and lists it in the project's "Call recordings" audio field. */
async function keepRecording(org: string, projectId: string, recording: { bytes: Buffer; contentType: string }, conversation: ReturnType<typeof conversationFields>) {
  const { keepAudio } = await import("../custom_fields/audio-import.js");
  const label = `Google LSA call ${conversation.at.slice(0, 16)}${conversation.durationSeconds ? ` (${Math.floor(conversation.durationSeconds / 60)}:${String(conversation.durationSeconds % 60).padStart(2, "0")})` : ""}`;
  const kept = await keepAudio(org, { type: "project", id: projectId }, { source: `google-lsa:${conversation.id}`, bytes: recording.bytes, contentType: recording.contentType, label, metadata: { source: "google_lsa_call_recording", google_conversation_id: conversation.id, google_lead_id: conversation.leadId, call_duration_seconds: conversation.durationSeconds } });
  const { updateProjectData } = await import("../platform/project_document_mutation.js");
  const { projectPhotoReference } = await import("../projects/media-assignment.js");
  await updateProjectData(org, projectId, data => {
    const values = { ...object(data.custom_field_values || data.custom_fields) };
    const recordings = Array.isArray(values[RECORDING_FIELD]) ? (values[RECORDING_FIELD] as unknown[]).map(object) : [];
    const photos = Array.isArray(data.photos) ? [...data.photos] : [];
    const schema = object(data.custom_field_schema), fields = Array.isArray(schema.fields) ? [...schema.fields] : [];
    const listed = recordings.some(r => text(r.media_id) === kept.reference.media_id), inLibrary = photos.some(p => text(object(p).media_id || object(p).id) === kept.reference.media_id);
    const defined = fields.some(f => text(object(f).path || object(f).key) === RECORDING_FIELD);
    if (listed && inLibrary && defined) return null;
    if (!inLibrary) photos.push(projectPhotoReference(kept.media, projectId));
    // The field is the project's own (custom_field_schema), so only leads with recordings show it.
    if (!defined) fields.push({ entity: "project", path: RECORDING_FIELD, key: RECORDING_FIELD, type: "audio", cardinality: "many", label: "Call recordings", required: false, enabled: true, location: "overview", order: 0, description: "Calls this lead made through Google Local Services Ads." });
    const nextValues = { ...values, [RECORDING_FIELD]: listed ? recordings : [...recordings, kept.reference] };
    return { ...data, photos, custom_field_schema: { ...schema, fields }, custom_field_values: nextValues, custom_fields: nextValues };
  });
  return kept.reference.media_id;
}

async function processConversation(org: string, acct: Obj, client: LsaClient, conversation: ReturnType<typeof conversationFields>, projectId: string) {
  const key = `${text(acct.id)}:${conversation.id}`;
  const prior = await read(org, CONVERSATION_KIND, key);
  if (prior?.state === "done" || prior?.state === "recording_failed") return "seen";
  if (!prior) {
    const { emitWorkEvent } = await import("../work/engine.js");
    await emitWorkEvent({ organization_id: org, branch_id: text(acct.branchId) || "default", project_id: projectId, type: "lead.conversation", idempotency_key: `lead.conversation:google_lsa:${conversation.id}`,
      payload: { source: GOOGLE_LSA_PROVIDER, connection_id: text(acct.id), google_lead_id: conversation.leadId, conversation_id: conversation.id, channel: conversation.channel, participant: conversation.participant,
        occurred_at: conversation.at, ...(conversation.channel === "PHONE_CALL" ? { duration_seconds: conversation.durationSeconds, has_recording: !!conversation.recordingUrl } : {}),
        ...(conversation.text ? { text: conversation.text } : {}), ...(conversation.attachments ? { attachment_count: conversation.attachments } : {}) } });
  }
  if (!conversation.recordingUrl) { await save(org, CONVERSATION_KIND, key, { state: "done", projectId, at: now() }); return "event"; }
  const attempts = Number(prior?.attempts || 0) + 1;
  try {
    const recording = await client.recording(conversation.recordingUrl);
    const mediaId = await keepRecording(org, projectId, recording, conversation);
    await save(org, CONVERSATION_KIND, key, { state: "done", projectId, mediaId, attempts, at: now() });
    return "recording";
  } catch (error) {
    // The URL is kept only for the retry; it is not shown anywhere.
    await save(org, CONVERSATION_KIND, key, { state: attempts >= RECORDING_ATTEMPTS ? "recording_failed" : "recording_pending", projectId, attempts, reason: safeMessage(error), conversation, nextAt: new Date(Date.now() + 2 ** attempts * 60_000).toISOString(), at: now() });
    return "recording_pending";
  }
}

async function sendFeedback(org: string, acct: Obj, client: LsaClient) {
  const settings = { ...DEFAULT_FEEDBACK, ...object(acct.feedback) };
  if (!settings.enabled) return 0;
  const { listEventRecords } = await import("../work/storage.js");
  const { readDocument } = await import("../platform/storage.js");
  const cursor = text(acct.feedbackCursor) || now();
  const events = (await listEventRecords(org, { type_prefix: "opportunity.", limit: 200 }) as Obj[])
    .filter(e => ["opportunity.won", "opportunity.lost"].includes(text(e.type)) && text(e.created_at) > cursor).sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)));
  let sent = 0, last = cursor;
  for (const event of events) {
    last = text(event.created_at);
    const project = object(object(await readDocument(org, "projects", text(event.project_id)).catch(() => null))?.data);
    const source = object(project.lead_source);
    if (text(source.provider) !== GOOGLE_LSA_PROVIDER || text(source.connection_id) !== text(acct.id)) continue;
    const leadId = digits(source.external_id), resource = text(object(source.provider_fields).resource_name);
    if (!leadId || !resource || await read(org, FEEDBACK_KIND, `${text(acct.id)}:${leadId}`)) continue;
    const outcome = object(text(event.type) === "opportunity.won" ? settings.won : settings.lost), answer = text(outcome.answer);
    const satisfied = answer === "VERY_SATISFIED" || answer === "SATISFIED", dissatisfied = answer === "DISSATISFIED" || answer === "VERY_DISSATISFIED";
    const reason = text(outcome.reason) || (satisfied ? "OTHER_SATISFIED_REASON" : "OTHER_DISSATISFIED_REASON"), comment = text(outcome.comment);
    const body: Obj = { surveyAnswer: answer,
      ...(satisfied ? { surveySatisfied: { surveySatisfiedReason: reason, ...(comment ? { otherReasonComment: comment } : {}) } } : {}),
      ...(dissatisfied ? { surveyDissatisfied: { surveyDissatisfiedReason: reason, ...(comment ? { otherReasonComment: comment } : {}) } } : {}) };
    // Recorded before the call: feedback is sent at most once per lead, even if the answer is lost.
    await save(org, FEEDBACK_KIND, `${text(acct.id)}:${leadId}`, { state: "sending", event: text(event.type), body, projectId: text(event.project_id), at: now() }, 0);
    try {
      const result = await client.feedback(resource, body);
      await save(org, FEEDBACK_KIND, `${text(acct.id)}:${leadId}`, { state: "sent", event: text(event.type), body, projectId: text(event.project_id), creditIssuanceDecision: text(result.creditIssuanceDecision), at: now() });
      sent++;
    } catch (error) {
      await save(org, FEEDBACK_KIND, `${text(acct.id)}:${leadId}`, { state: "failed", event: text(event.type), body, projectId: text(event.project_id), reason: safeMessage(error), at: now() });
    }
  }
  if (last !== cursor) await saveAccount(org, text(acct.id), { feedbackCursor: last });
  return sent;
}

/** One poll of one account: new leads, then conversations, then recordings to retry, then feedback. */
export async function pollAccount(org: string, key: string) {
  return runPlatformTask(`google-lsa:${org}:${key}`, 0, async () => {
    const acct = await read(org, GOOGLE_LSA_KIND, key);
    if (!acct || acct.enabled !== true || acct.status !== "active" || !digits(acct.customerId)) return { skipped: true };
    const counts = { leads: Number(object(acct.counts).leads || 0), skipped: Number(object(acct.counts).skipped || 0), conversations: Number(object(acct.counts).conversations || 0), recordings: Number(object(acct.counts).recordings || 0), feedback: Number(object(acct.counts).feedback || 0) };
    const pollMs = Math.max(2, Number(acct.pollMinutes || 5)) * 60_000;
    try {
      const ctx = await backgroundAuthContext(org, text(acct.owner));
      await authorizeLeadImport(ctx, text(acct.branchId) || "default");
      const client = clientFor(org, acct);
      const start = googleDateTime(new Date(Date.parse(text(acct.connectedAt) || now()) - Number(acct.backfillDays ?? 7) * 86_400_000));
      // Leads, oldest first; the cursor commits after each lead's intake outcome is durable.
      let leadCursor = safeDate(text(acct.leadCursor)) || start, leadsCaughtUp = true;
      const leadRows = await client.search(LEAD_QUERY(leadCursor));
      if (leadRows.length >= LEAD_BATCH) leadsCaughtUp = false;
      for (const row of leadRows) {
        const mapped = mapLead(row, acct);
        const created = safeDate(text(object(row.localServicesLead).creationDateTime));
        if (!mapped.leadId) continue;
        const identity = { source_id: `google-lsa:${key}`, external_id: mapped.leadId, connection_id: key, branch_id: text(acct.branchId) || "default" };
        // The cursor is inclusive, so the newest lead is read again on the next poll: a lead already passed over is not
        // counted (or recorded) twice (GP-585).
        if (mapped.skip) { if (!(await leadDeliveryRecord(org, identity.source_id, mapped.leadId))) { await recordLeadRejection(org, identity, mapped.reason); counts.skipped++; } }
        else {
          try { const result = await importLead(org, mapped.lead); if (!result.duplicate) counts.leads++; }
          catch (error) {
            const code = text(object(error).code), status = Number(object(error).statusCode || 0);
            if (code === "lead_processing") { leadsCaughtUp = false; break; }
            // A lead that cannot be taken in is recorded for review; it never holds up the leads after it.
            if (error instanceof z.ZodError || (status >= 400 && status < 500)) { await recordLeadRejection(org, identity, "The lead could not be imported. Check its details in Google Ads.", "failed"); counts.skipped++; }
            else throw error;
          }
        }
        if (created && created > leadCursor) { leadCursor = created; await saveAccount(org, key, { leadCursor }); }
      }
      // Conversations, for leads that were imported. Until the leads are caught up, a conversation may belong to a
      // lead that has not arrived yet, so conversations wait for the next poll.
      let conversationCursor = safeDate(text(acct.conversationCursor)) || start;
      for (const row of leadsCaughtUp ? await client.search(CONVERSATION_QUERY(conversationCursor)) : []) {
        const conversation = conversationFields(row);
        if (!conversation.id || !conversation.leadId) continue;
        const projectId = await projectForLead(org, acct, conversation.leadId);
        if (!projectId) {
          // Its lead is being taken in now: try again next poll. Otherwise it was never imported (from before the
          // window, wiped out, or refused) and its conversations are passed over.
          const delivery = await leadDeliveryRecord(org, `google-lsa:${key}`, conversation.leadId);
          if (delivery?.state === "processing") break;
        } else {
          const outcome = await processConversation(org, acct, client, conversation, projectId);
          if (outcome !== "seen") counts.conversations++;
          if (outcome === "recording") counts.recordings++;
        }
        const at = safeDate(conversation.at);
        if (at && at > conversationCursor) { conversationCursor = at; await saveAccount(org, key, { conversationCursor }); }
      }
      // Recordings that failed before, when their wait is over.
      for (const pending of (await list(org, CONVERSATION_KIND)).filter(p => text(p.id).startsWith(`${key}:`) && p.state === "recording_pending" && text(p.nextAt) <= now()).slice(0, 10)) {
        if (await processConversation(org, acct, client, pending.conversation as ReturnType<typeof conversationFields>, text(pending.projectId)) === "recording") counts.recordings++;
      }
      counts.feedback += await sendFeedback(org, (await read(org, GOOGLE_LSA_KIND, key)) || acct, client);
      await saveAccount(org, key, { counts, lastPollAt: now(), lastError: "", failures: 0, nextPollAt: new Date(Date.now() + pollMs).toISOString() });
      return { skipped: false, counts };
    } catch (error) {
      const failures = Number(acct.failures || 0) + 1;
      await saveAccount(org, key, { counts, lastPollAt: now(), lastError: safeMessage(error), failures, nextPollAt: new Date(Date.now() + Math.min(6 * 3_600_000, pollMs * 2 ** Math.min(failures, 6))).toISOString() });
      return { skipped: false, error: safeMessage(error) };
    }
  });
}

/** The worker lane: due accounts across organizations, a few per tick. */
export async function googleLsaTick() {
  const rows = await db().prepare(`SELECT organization_id,id,value_json FROM integration_objects WHERE kind='${GOOGLE_LSA_KIND}' ORDER BY updated_at`).all();
  const due = rows.map(r => ({ org: String(r.organization_id), key: String(r.id), value: object(JSON.parse(String(r.value_json))) }))
    .filter(r => r.value.enabled === true && r.value.status === "active" && text(r.value.nextPollAt) <= now()).slice(0, 5);
  for (const row of due) await pollAccount(row.org, row.key).catch(() => undefined);
}

export async function pollNow(ctx: PlatformAuthContext, key: string) {
  const acct = await account(ctx.orgId, key);
  await authorizeLeadImport(ctx, text(acct.branchId) || "default");
  const result = await pollAccount(ctx.orgId, key);
  return { result: result.ran ? result.value : { busy: true }, account: publicAccount(await account(ctx.orgId, key)) };
}
