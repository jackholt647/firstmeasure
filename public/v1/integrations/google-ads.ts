import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { backgroundAuthContext, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { env } from "../src/config/env.js";
import { runPlatformTask } from "../platform/worker_tasks.js";
import { importLead, recordLeadRejection, leadDeliveryRecord, type ImportedLead } from "../leads/intake.js";
import { authorizeLeadImport } from "./lead-intake.js";
import { db, list, read, save, now } from "./storage.js";
import { secrets, storeCredentials } from "./credentials.js";
import { requestExternal } from "./transport.js";
import { googleAccountEmail, GOOGLE_EMAIL_SCOPE, GOOGLE_USERINFO, appAccessToken, beginAppAuthorization, forgetAppConnection, providerAppConfig, type AppConnectionConsumer } from "./provider-apps.js";
import type { Connector, Obj } from "./contracts.js";
import { SAMPLE_CONVERSATIONS, SAMPLE_CUSTOMER_ID, SAMPLE_LEADS, sampleLeadForm, sampleRecording } from "./google-ads-fixtures.js";

// Google Ads, one connection per organization (docs/architecture/lead-import.md, "Google Ads"). It brings in the two
// kinds of lead Google offers an API for:
//
//   - Local Services leads, read through the Google Ads API (`local_services_lead`, `local_services_lead_conversation`)
//     with one Google sign-in on the platform's provider app `google` (provider-apps.ts, scope adwords). The platform worker polls
//     each chosen Ads account with a cursor; conversations become `lead.conversation` events on the lead's project and
//     call recordings are kept in the project's library. Won and lost leads can be reported back to Google.
//   - Lead form submissions, which Google delivers only by webhook: the person pastes a FirstMate URL and a key we make
//     into the lead form in Google Ads. The key is checked on every delivery. This half needs no sign-in.
//
// Every lead enters through importLead → receiveLead, so the delivery ledger makes each lead arrive once.

export const GOOGLE_ADS_KIND = "google-ads";
export const GOOGLE_ADS_KEY = "google_ads";
const APP = "google";
const ADWORDS = "https://www.googleapis.com/auth/adwords";
const CONSUMER = "google_ads";
/** LSA leads keep the provider name the CRM source catalog already matches; lead form leads are `google_ads`. */
export const LSA_PROVIDER = "google_lsa";
export const FORM_PROVIDER = "google_ads";
export const RECORDING_FIELD = "lead_call_recordings";
const CURSOR_KIND = "google-ads-cursor";
const CONVERSATION_KIND = "google-ads-conversation";
const FEEDBACK_KIND = "google-ads-feedback";
const HOOK_KIND = "google-ads-form-hook";
const FORM_SECRET = "google_ads_forms";
const SYSTEM_ORG = "__system__";
const CAPABILITY = "platform.lead_import";
const PERMISSION = "manage_company_settings";
const ADS_ORIGIN = "https://googleads.googleapis.com";
const DEFAULT_API_VERSION = "v26";
const LEAD_BATCH = 50, CONVERSATION_BATCH = 200, RECORDING_ATTEMPTS = 6, MAX_ACCOUNTS = 100;

// The lead form key is a connection secret like any other (credentials.ts binds stored values to a definition).
const FORM_VAULT = { name: "Google Ads lead forms", baseUrl: ADS_ORIGIN, auth: { kind: "none" }, credentialFields: [{ key: "key", label: "Lead form key", secret: true, required: true }] } as unknown as Connector;

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const digits = (value: unknown) => text(value).replace(/\D/g, "");

// ── Configuration ────────────────────────────────────────────────────────────

async function serverConfig(key: string) {
  const { readInternalDocument } = await import("../internal/storage.js");
  const document = await readInternalDocument("server_config", key).catch(() => null);
  const value = object(object(document?.data)).value;
  if (value !== undefined && value !== null && value !== "") return text(value);
  return text(process.env[key.toUpperCase()]);
}
const publicOrigin = () => text(process.env.CONNECTIONS_PUBLIC_ORIGIN).replace(/\/$/, "");
export async function googleAdsConfig() {
  const app = await providerAppConfig(APP);
  const developerToken = await serverConfig("google_ads_developer_token");
  const apiVersion = (await serverConfig("google_ads_api_version")) || DEFAULT_API_VERSION;
  return { oauthConfigured: app.configured, formsConfigured: /^https:\/\//.test(publicOrigin()), developerToken, apiVersion: /^v\d{2}$/.test(apiVersion) ? apiVersion : DEFAULT_API_VERSION };
}
/** A sample connection reads recorded fixtures; it exists for development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.GOOGLE_ADS_SAMPLES === "1";
}
const formUrl = (hookId: string) => publicOrigin() ? `${publicOrigin()}/v1/integrations/google-ads/lead-forms/${hookId}` : "";

// ── The connection ───────────────────────────────────────────────────────────

const feedbackAnswer = z.enum(["VERY_SATISFIED", "SATISFIED", "NEUTRAL", "DISSATISFIED", "VERY_DISSATISFIED"]);
const satisfiedReason = z.enum(["BOOKED_CUSTOMER", "LIKELY_BOOKED_CUSTOMER", "SERVICE_RELATED", "HIGH_VALUE_SERVICE", "OTHER_SATISFIED_REASON"]);
const dissatisfiedReason = z.enum(["GEO_MISMATCH", "JOB_TYPE_MISMATCH", "NOT_READY_TO_BOOK", "SPAM", "DUPLICATE", "SOLICITATION", "OTHER_DISSATISFIED_REASON"]);
const outcomeFeedback = z.object({ answer: feedbackAnswer, reason: z.union([satisfiedReason, dissatisfiedReason]).optional(), comment: z.string().trim().max(500).optional() }).strict();
const settingsSchema = z.object({
  branchId: z.string().trim().min(1).max(120).optional(),
  /** The Ads accounts Local Services leads come from: ids from `accessible`, each with the manager it is reached through. */
  accounts: z.array(z.object({ customerId: z.string().trim().max(20), loginCustomerId: z.string().trim().max(20).optional() }).strict()).max(MAX_ACCOUNTS).optional(),
  lsaEnabled: z.boolean().optional(),
  formsEnabled: z.boolean().optional(),
  backfillDays: z.number().int().min(0).max(90).optional(),
  pollMinutes: z.number().int().min(5).max(1440).optional(),
  notificationRoleIds: z.array(z.string().max(120)).max(50).optional(),
  feedback: z.object({ enabled: z.boolean(), won: outcomeFeedback.optional(), lost: outcomeFeedback.optional() }).strict().optional(),
  expectedRevision: z.number().int().optional()
}).strict();
const DEFAULT_FEEDBACK = { enabled: false, won: { answer: "VERY_SATISFIED", reason: "BOOKED_CUSTOMER" }, lost: { answer: "DISSATISFIED", reason: "NOT_READY_TO_BOOK" } };

async function current(org: string) {
  return read(org, GOOGLE_ADS_KIND, GOOGLE_ADS_KEY);
}
async function requireConnection(org: string) {
  const found = await current(org);
  if (!found) throw notFound("google_ads_missing", "Google Ads is not connected.");
  return found;
}
/** Saves a change to the connection, merging counts, under the connection's lock. */
async function saveConnection(org: string, patch: Obj) {
  return db().transaction(async () => {
    const found = await current(org);
    if (!found) return null;
    const { id: _id, revision, ...rest } = found;
    return save(org, GOOGLE_ADS_KIND, GOOGLE_ADS_KEY, { ...rest, ...patch, counts: { ...object(rest.counts), ...object(patch.counts) } }, Number(revision));
  }, `${org}:${GOOGLE_ADS_KIND}`);
}

/** What Settings sees: no tokens, no cursors. The lead form key is shown, because the person pastes it into Google Ads. */
async function publicConnection(org: string, c: Obj) {
  const forms = object(c.forms), hookId = text(forms.hookId);
  const key = hookId ? text((await secrets(org, FORM_SECRET, FORM_VAULT).catch(() => ({} as Obj))).key) : "";
  return {
    id: GOOGLE_ADS_KEY, revision: c.revision, mode: c.mode, status: c.status, branchId: text(c.branchId) || "default",
    signedIn: c.mode === "sample" || !!c.authorizedAt, authorizedAt: c.authorizedAt || "", signedInAs: text(c.signedInAs), connectedBy: c.owner || "",
    accessible: Array.isArray(c.accessible) ? c.accessible : [],
    accounts: Array.isArray(c.accounts) ? c.accounts : [],
    lsaEnabled: c.lsaEnabled === true, backfillDays: c.backfillDays ?? 7, pollMinutes: c.pollMinutes ?? 15,
    notificationRoleIds: c.notificationRoleIds || [], feedback: { ...DEFAULT_FEEDBACK, ...object(c.feedback) },
    lastPollAt: c.lastPollAt || "", nextPollAt: c.nextPollAt || "", lastError: c.lastError || "", counts: object(c.counts),
    forms: { enabled: forms.enabled === true, url: hookId ? formUrl(hookId) : "", key, lastReceivedAt: forms.lastReceivedAt || "", lastTestAt: forms.lastTestAt || "", lastError: forms.lastError || "" },
    connectedAt: c.connectedAt || ""
  };
}

export async function googleAdsState(ctx: PlatformAuthContext) {
  const config = await googleAdsConfig(), c = await current(ctx.orgId);
  return { configured: { oauth: config.oauthConfigured, forms: config.formsConfigured }, samplesAllowed: samplesAllowed(), connection: c ? await publicConnection(ctx.orgId, c) : null };
}

/** The organization's CRM source catalog names both kinds of lead (crm/sources.ts), added once when they are turned on. */
async function ensureCatalogSource(org: string, kind: "lsa" | "forms") {
  const sources = await import("../crm/sources.js");
  const catalog = await sources.readSourceCatalog(org);
  const provider = kind === "lsa" ? LSA_PROVIDER : FORM_PROVIDER, id = kind === "lsa" ? "google_lsa" : "google_ads";
  if (catalog.sources.some(s => s.id === id || JSON.stringify(s.rules).includes(`"${provider}"`))) return;
  await sources.saveSourceCatalog(org, { ...catalog, sources: [...catalog.sources, { id, label: kind === "lsa" ? "Google LSA" : "Google Ads", parent_id: "", channel: "paid", active: true, position: catalog.sources.length, rules: { match: "all", rules: [{ field: "lead_source.provider", operator: "equals", value: provider }] } }] });
}

/** Starts the connection: a Google sign-in (Local Services leads), a sample on dev hosts, or lead forms alone. */
export async function connectGoogleAds(ctx: PlatformAuthContext, raw: unknown) {
  const input = z.object({ mode: z.enum(["google", "sample", "forms"]).default("google"), branchId: z.string().trim().min(1).max(120).default("default") }).strict().parse(raw ?? {});
  await authorizeLeadImport(ctx, input.branchId);
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden("google_ads_samples", "The sample Google Ads account is for development hosts.");
  const config = await googleAdsConfig();
  if (input.mode === "google" && !config.oauthConfigured) throw conflict("google_ads_unconfigured", "Signing in to Google Ads is not configured on this server yet.");
  let c = await current(ctx.orgId);
  if (c && input.mode === "sample" && c.mode !== "sample") throw conflict("google_ads_connected", "Google Ads is already connected. Disconnect it first to try the sample.");
  if (!c) {
    const time = now();
    c = await save(ctx.orgId, GOOGLE_ADS_KIND, GOOGLE_ADS_KEY, {
      mode: input.mode === "sample" ? "sample" : "google", owner: ctx.userId, branchId: input.branchId, backfillDays: 7, pollMinutes: 15,
      feedback: DEFAULT_FEEDBACK, counts: {}, connectedAt: time, forms: {},
      status: input.mode === "sample" ? "active" : input.mode === "google" ? "authorizing" : "active",
      accessible: input.mode === "sample" ? [{ id: SAMPLE_CUSTOMER_ID, name: "Sample roofing company", manager: false, managerId: "" }] : [],
      accounts: input.mode === "sample" ? [{ customerId: SAMPLE_CUSTOMER_ID, loginCustomerId: "", name: "Sample roofing company" }] : [],
      lsaEnabled: input.mode === "sample", authorizedAt: input.mode === "sample" ? time : "", nextPollAt: time
    }, 0);
    if (input.mode === "sample") await ensureCatalogSource(ctx.orgId, "lsa");
  }
  if (input.mode === "forms") return { connection: await publicConnection(ctx.orgId, await enableForms(ctx.orgId, c)) };
  if (input.mode === "sample") return { connection: await publicConnection(ctx.orgId, c) };
  if (c.mode === "sample") throw conflict("google_ads_sample", "This is the sample account. Disconnect it to sign in to Google.");
  return { connection: await publicConnection(ctx.orgId, c), authorizeUrl: (await beginAppAuthorization(ctx, CONSUMER, GOOGLE_ADS_KEY)).url };
}

export async function authorizeGoogleAds(ctx: PlatformAuthContext) {
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  if (c.mode === "sample") throw conflict("google_ads_sample", "The sample account does not sign in to Google.");
  return beginAppAuthorization(ctx, CONSUMER, GOOGLE_ADS_KEY);
}

export async function updateGoogleAds(ctx: PlatformAuthContext, raw: unknown) {
  const input = settingsSchema.parse(raw ?? {});
  const c = await requireConnection(ctx.orgId);
  const branchId = input.branchId || text(c.branchId) || "default";
  await authorizeLeadImport(ctx, branchId);
  const accessible = (Array.isArray(c.accessible) ? c.accessible : []).map(object);
  let accounts = (Array.isArray(c.accounts) ? c.accounts : []).map(object);
  if (input.accounts) {
    accounts = [];
    for (const choice of input.accounts) {
      const id = digits(choice.customerId), found = accessible.find(a => text(a.id) === id);
      // Only accounts this sign-in was seen to reach, through the manager it was seen under.
      if (!found || found.manager === true) throw badRequest("google_ads_account", "Choose Ads accounts this Google sign-in can reach.");
      if (!accounts.some(a => a.customerId === id)) accounts.push({ customerId: id, loginCustomerId: text(found.managerId), name: text(found.name) });
    }
  }
  const lsaEnabled = input.lsaEnabled ?? c.lsaEnabled === true;
  if (lsaEnabled && c.mode !== "sample" && !c.authorizedAt) throw conflict("google_ads_signin", "Sign in to Google Ads first.");
  if (lsaEnabled && !accounts.length) throw badRequest("google_ads_account", "Choose the Ads accounts to import Local Services leads from.");
  const feedback = input.feedback ? { ...DEFAULT_FEEDBACK, ...object(c.feedback), ...input.feedback } : c.feedback;
  // Feedback covers outcomes from the moment it is turned on, never older wins and losses.
  const feedbackCursor = input.feedback?.enabled && !object(c.feedback).enabled ? now() : c.feedbackCursor;
  const { id: _id, revision, ...rest } = c;
  let saved = await save(ctx.orgId, GOOGLE_ADS_KIND, GOOGLE_ADS_KEY, {
    ...rest, branchId, accounts, lsaEnabled, feedback, feedbackCursor,
    backfillDays: input.backfillDays ?? c.backfillDays, pollMinutes: input.pollMinutes ?? c.pollMinutes,
    notificationRoleIds: input.notificationRoleIds ?? c.notificationRoleIds,
    status: c.status === "choose_accounts" && accounts.length ? "active" : c.status, nextPollAt: lsaEnabled ? now() : c.nextPollAt
  }, input.expectedRevision ?? Number(revision));
  if (lsaEnabled) await ensureCatalogSource(ctx.orgId, "lsa");
  if (input.formsEnabled === true) saved = await enableForms(ctx.orgId, saved);
  if (input.formsEnabled === false) saved = (await saveConnection(ctx.orgId, { forms: { ...object(saved.forms), enabled: false } })) || saved;
  return publicConnection(ctx.orgId, saved);
}

/** Lead forms on: makes the URL and key the first time; later the same ones are reused, so Google keeps delivering. */
async function enableForms(org: string, c: Obj) {
  let forms = object(c.forms), hookId = text(forms.hookId);
  if (!hookId) {
    hookId = `gaf_${randomBytes(18).toString("base64url")}`;
    await storeCredentials(org, FORM_SECRET, FORM_VAULT, { key: randomBytes(24).toString("base64url") });
    // The only shared row: which organization a URL belongs to. It holds nothing else.
    await save(SYSTEM_ORG, HOOK_KIND, hookId, { org }, 0);
  }
  forms = { ...forms, hookId, enabled: true };
  await ensureCatalogSource(org, "forms");
  return (await saveConnection(org, { forms })) || c;
}

/** A new key for lead forms. The old one stops working at once; the person updates it in Google Ads. */
export async function newFormKey(ctx: PlatformAuthContext) {
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  if (!text(object(c.forms).hookId)) throw conflict("google_ads_forms_off", "Turn on lead forms first.");
  await storeCredentials(ctx.orgId, FORM_SECRET, FORM_VAULT, { key: randomBytes(24).toString("base64url") });
  return publicConnection(ctx.orgId, await requireConnection(ctx.orgId));
}

export async function disconnectGoogleAds(ctx: PlatformAuthContext) {
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  if (c.mode === "google") await forgetAppConnection(ctx.orgId, APP, GOOGLE_ADS_KEY);
  await db().prepare("DELETE FROM integration_secrets WHERE organization_id=? AND connection_id=?").run(ctx.orgId, FORM_SECRET);
  const hookId = text(object(c.forms).hookId);
  if (hookId) await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(SYSTEM_ORG, HOOK_KIND, hookId);
  // Leads already imported stay, with their recordings. A new connection starts its own windows.
  for (const kind of [GOOGLE_ADS_KIND, CURSOR_KIND, CONVERSATION_KIND])
    await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=?").run(ctx.orgId, kind);
  return { disconnected: true };
}

// ── Sign-in (provider app `google`, scope adwords) ───────────────────────────────────────

export const googleAdsConsumer: AppConnectionConsumer = {
  app: APP,
  // Only the Ads scope, added to whatever this Google account already granted FirstMate; refused if it is unticked.
  scopes: [ADWORDS, GOOGLE_EMAIL_SCOPE],
  requireScopes: true,
  capability: CAPABILITY,
  permission: PERMISSION,
  async accepts(ctx) {
    const c = await current(ctx.orgId);
    if (!c) throw notFound("google_ads_missing", "Google Ads is not connected.");
    if (c.mode === "sample") throw conflict("google_ads_sample", "The sample account does not sign in to Google.");
    await authorizeLeadImport(ctx, text(c.branchId) || "default");
  },
  async authorized(ctx) {
    let accessible: Obj[] = [], lastError = "";
    try { accessible = await listAccessible(ctx.orgId); } catch (error) { lastError = safeMessage(error); }
    const signedInAs = await appAccessToken(ctx.orgId, APP, GOOGLE_ADS_KEY)
      .then(token => requestExternal(GOOGLE_USERINFO, { method: "GET", headers: { Authorization: `Bearer ${token}` }, maxBytes: 100_000 }))
      .then(r => r.status === 200 ? googleAccountEmail(object(JSON.parse(r.body || "{}"))) : "").catch(() => "");
    const c = await requireConnection(ctx.orgId);
    const clients = accessible.filter(a => a.manager !== true);
    // Accounts already chosen stay chosen if this sign-in still reaches them; one reachable account is chosen for you.
    let accounts = (Array.isArray(c.accounts) ? c.accounts : []).map(object).filter(a => clients.some(x => text(x.id) === text(a.customerId)));
    if (!accounts.length && clients.length === 1) accounts = [{ customerId: text(clients[0]!.id), loginCustomerId: text(clients[0]!.managerId), name: text(clients[0]!.name) }];
    const saved = await saveConnection(ctx.orgId, { accessible, accounts, signedInAs, owner: ctx.userId, authorizedAt: now(), lastError, failures: 0,
      status: accounts.length ? "active" : "choose_accounts", lsaEnabled: c.lsaEnabled === true || accounts.length === 1 && !c.authorizedAt, nextPollAt: now() });
    if (saved?.lsaEnabled) await ensureCatalogSource(ctx.orgId, "lsa");
    return publicConnection(ctx.orgId, saved || c);
  }
};

// ── Google Ads API client ─────────────────────────────────────────────────────

class GoogleAdsError extends Error {
  constructor(public status: number, public reason: string) { super(`Google Ads API ${status}${reason ? ` ${reason}` : ""}`); }
}
/** A message for Settings: the provider status and error code only, never provider bodies or lead data. */
function safeMessage(error: unknown) {
  if (error instanceof GoogleAdsError) {
    if (error.reason.includes("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") || error.reason.includes("DEVELOPER_TOKEN"))
      return "FirstMate's Google Ads API access isn't approved for live accounts yet. FirstMate support is on it.";
    if (error.status === 401 || error.reason.includes("UNAUTHENTICATED")) return "Google sign-in expired. Sign in again.";
    if (error.reason.includes("RESOURCE_EXHAUSTED") || error.status === 429) return "Google limited how often FirstMate can check today. Leads catch up on the next check.";
    if (error.status === 403) return `Google refused access (${error.reason || "permission denied"}). Check that this sign-in can reach the account.`;
    return error.message;
  }
  const code = text(object(error).code);
  if (code === "oauth_reconnect") return "Google sign-in expired. Sign in again.";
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

/** One Ads account as the client reaches it: its id and the manager account it is reached through. */
export type AdsAccount = { customerId: string; loginCustomerId?: string };
export type AdsClient = {
  search(account: AdsAccount, query: string): Promise<Obj[]>;
  accessibleCustomers(): Promise<string[]>;
  recording(url: string): Promise<{ bytes: Buffer; contentType: string }>;
  feedback(account: AdsAccount, resourceName: string, body: Obj): Promise<Obj>;
};

/** Google-hosted addresses get the sign-in's token; anything else is fetched without it. */
function googleHost(url: string) {
  try { const parsed = new URL(url); return parsed.protocol === "https:" && /(^|\.)(google\.com|googleapis\.com|googleusercontent\.com)$/.test(parsed.hostname); } catch { return false; }
}

export function googleClient(org: string): AdsClient {
  const headers = async (account?: AdsAccount) => {
    const config = await googleAdsConfig();
    return { Authorization: `Bearer ${await appAccessToken(org, APP, GOOGLE_ADS_KEY)}`, "Content-Type": "application/json",
      ...(config.developerToken ? { "developer-token": config.developerToken } : {}), ...(digits(account?.loginCustomerId) ? { "login-customer-id": digits(account?.loginCustomerId) } : {}) };
  };
  const call = async (path: string, method: string, account?: AdsAccount, body?: Obj) => {
    const config = await googleAdsConfig();
    const response = await requestExternal(`${ADS_ORIGIN}/${config.apiVersion}/${path}`, { method, headers: await headers(account), ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 25_000_000 });
    if (response.status !== 200) throw new GoogleAdsError(response.status, googleReason(response.status, response.body));
    return object(JSON.parse(response.body || "{}"));
  };
  return {
    async search(account, query) {
      const rows: Obj[] = []; let pageToken = "";
      for (let page = 0; page < 20; page++) {
        const result = await call(`customers/${digits(account.customerId)}/googleAds:search`, "POST", account, { query, ...(pageToken ? { pageToken } : {}) });
        rows.push(...(Array.isArray(result.results) ? result.results.map(object) : []));
        pageToken = text(result.nextPageToken);
        if (!pageToken) break;
      }
      return rows;
    },
    async accessibleCustomers() {
      const names = (await call("customers:listAccessibleCustomers", "GET")).resourceNames;
      return (Array.isArray(names) ? names : []).map(n => digits(text(n).split("/").pop())).filter(Boolean).slice(0, MAX_ACCOUNTS);
    },
    async recording(url) {
      const { safeFetch } = await import("../platform/security/safe-fetch.js");
      const { AUDIO_MAX_BYTES } = await import("../custom_fields/audio-import.js");
      // Whether Google's recording URL needs the token is not documented; send it only to Google hosts (safeFetch also
      // drops it on a redirect to another origin).
      const auth: Record<string, string> = googleHost(url) ? { Authorization: (await headers()).Authorization } : {};
      const fetched = await safeFetch(url, { accept: ["audio/"], maxBytes: AUDIO_MAX_BYTES, timeoutMs: 30_000, headers: auth });
      if (fetched.status !== 200) throw new GoogleAdsError(fetched.status, "recording");
      return { bytes: fetched.body, contentType: fetched.contentType };
    },
    async feedback(account, resourceName, body) {
      if (!/^customers\/\d+\/localServicesLeads\/\d+$/.test(resourceName)) throw badRequest("google_ads_lead", "Unknown Google lead.");
      return call(`${resourceName}:provideLeadFeedback`, "POST", account, body);
    }
  };
}

/** Recorded fixtures in the REST shape, filtered by the query's `>=` window like Google would. */
export function sampleClient(c: Obj): AdsClient {
  const base = Date.parse(text(c.connectedAt)) || Date.now();
  const at = (minutesAgo: number) => googleDateTime(new Date(base - minutesAgo * 60_000));
  const since = (query: string) => /(?:creation_date_time|event_date_time)\s*>=\s*'([^']+)'/.exec(query)?.[1] || "";
  return {
    async search(_account, query) {
      const from = since(query);
      if (/FROM\s+customer\b/.test(query)) return [{ customer: { id: SAMPLE_CUSTOMER_ID, descriptiveName: "Sample roofing company", manager: false } }];
      if (/FROM\s+local_services_lead_conversation\b/.test(query))
        return SAMPLE_CONVERSATIONS.map(s => ({ localServicesLeadConversation: { ...s.conversation, id: s.id, resourceName: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeadConversations/${s.id}`, lead: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeads/${s.leadId}`, eventDateTime: at(s.minutesAgo) } }))
          .filter(r => text(r.localServicesLeadConversation.eventDateTime) >= from);
      if (/FROM\s+local_services_lead\b/.test(query))
        return SAMPLE_LEADS.map(l => ({ localServicesLead: { ...l.lead, id: l.id, resourceName: `customers/${SAMPLE_CUSTOMER_ID}/localServicesLeads/${l.id}`, campaign: `customers/${SAMPLE_CUSTOMER_ID}/campaigns/5550001`, creationDateTime: at(l.minutesAgo) } }))
          .filter(r => text(r.localServicesLead.creationDateTime) >= from);
      return [];
    },
    async accessibleCustomers() { return [SAMPLE_CUSTOMER_ID]; },
    async recording(url) {
      if (!/^https:\/\/lsa-sample\.invalid\/recordings\/\d+\.wav$/.test(url)) throw new GoogleAdsError(404, "recording");
      return { bytes: sampleRecording(), contentType: "audio/wav" };
    },
    async feedback() { return { creditIssuanceDecision: "UNKNOWN", sample: true }; }
  };
}
let clientOverride: ((org: string, c: Obj) => AdsClient) | null = null;
/** Tests substitute a recorded client. */
export function setGoogleAdsClientForTests(factory: ((org: string, c: Obj) => AdsClient) | null) { clientOverride = factory; }
function clientFor(org: string, c: Obj) {
  return clientOverride ? clientOverride(org, c) : c.mode === "sample" ? sampleClient(c) : googleClient(org);
}

/**
 * Every Ads account the sign-in reaches: the accounts Google lists for it, and the client accounts under each manager
 * among them (reached with that manager as `login-customer-id`). Managers are listed but cannot be chosen.
 */
async function listAccessible(org: string) {
  const c = await requireConnection(org), client = clientFor(org, c);
  const out: Obj[] = [];
  const add = (row: Obj) => { if (out.length < MAX_ACCOUNTS && !out.some(o => o.id === row.id)) out.push(row); };
  for (const id of await client.accessibleCustomers()) {
    let name = "", manager = false;
    try {
      const row = object((await client.search({ customerId: id }, "SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1"))[0]);
      name = text(object(row.customer).descriptiveName); manager = object(row.customer).manager === true;
    } catch { /* Listed without a name. */ }
    add({ id, name, manager, managerId: "" });
    if (!manager) continue;
    try {
      for (const row of await client.search({ customerId: id, loginCustomerId: id }, "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager FROM customer_client WHERE customer_client.level = 1 AND customer_client.status = 'ENABLED'")) {
        const cc = object(row.customerClient), clientId = digits(cc.id);
        if (clientId && cc.manager !== true) add({ id: clientId, name: text(cc.descriptiveName), manager: false, managerId: id });
      }
    } catch { /* A manager whose clients cannot be listed still appears. */ }
  }
  return out;
}

/** Reads the accounts again (after a new account is shared with the sign-in). */
export async function refreshAccounts(ctx: PlatformAuthContext) {
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  const accessible = await listAccessible(ctx.orgId).catch(error => { throw conflict("google_ads_accounts", safeMessage(error)); });
  return publicConnection(ctx.orgId, (await saveConnection(ctx.orgId, { accessible })) || c);
}

// ── Local Services leads ─────────────────────────────────────────────────────

/** Google's "YYYY-MM-DD HH:MM:SS" (the account's time zone; the window overlaps, so a few hours either way only re-reads). */
export function googleDateTime(date: Date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}
const LEAD_TYPES: Record<string, string> = { PHONE_CALL: "call", MESSAGE: "message", BOOKING: "booking", COUPON: "coupon" };
const words = (value: unknown) => text(value).replace(/^xcat:/, "").replace(/^service_area_business_/, "").replace(/_/g, " ");
const lsaSource = (customerId: string) => `google-ads:lsa:${digits(customerId)}`;

export function mapLead(row: Obj, c: Obj, customerId: string): { skip: true; leadId: string; reason: string } | { skip: false; leadId: string; lead: ImportedLead } {
  const lead = object(row.localServicesLead), leadId = digits(lead.id) || digits(text(lead.resourceName).split("/").pop());
  const contact = object(lead.contactDetails);
  const name = text(contact.consumerName).slice(0, 300), phone = text(contact.phoneNumber).slice(0, 80), extension = text(contact.phoneNumberExtension).slice(0, 20);
  if (text(lead.leadStatus) === "WIPED_OUT" || (!name && !phone)) return { skip: true, leadId, reason: "Google removed this lead's contact details (wiped out), so there is nothing to import." };
  const type = LEAD_TYPES[text(lead.leadType)] || "lead";
  // A number with an extension is a Google tracking number shared by many callers: it never identifies the customer,
  // so it stays on the lead's source and is not given to contact matching.
  const tracking = !!extension;
  const service = words(lead.serviceId), category = words(lead.categoryId);
  return { skip: false, leadId, lead: {
    external_id: leadId, source_id: lsaSource(customerId), branch_id: text(c.branchId) || "default", source_kind: "connection_lead",
    connection_id: GOOGLE_ADS_KEY, provider: LSA_PROVIDER,
    title: name || (tracking ? "Google LSA caller" : phone) || "Google LSA lead",
    summary: [`Google Local Services ${type}`, service && `for ${service}`, category && `(${category})`].filter(Boolean).join(" ") + (text(object(lead.note).description) ? `. Note: ${text(object(lead.note).description).slice(0, 2000)}` : "") + (tracking ? `. Tracking number ${phone} ext. ${extension}.` : ""),
    // With no name and only a tracking number, the contact is named for where it came from.
    contacts: [{ name: name || (tracking ? "Google LSA caller" : ""), email: "", phones: !tracking && phone ? [phone] : [] }],
    provider_fields: {
      customer_id: digits(customerId), resource_name: text(lead.resourceName), lead_type: text(lead.leadType), lead_status: text(lead.leadStatus),
      category_id: text(lead.categoryId), service_id: text(lead.serviceId), lead_charged: lead.leadCharged === true, credit_state: text(object(lead.creditDetails).creditState),
      campaign: text(lead.campaign), locale: text(lead.locale), created_at_google: text(lead.creationDateTime), feedback_submitted: lead.leadFeedbackSubmitted === true,
      ...(tracking ? { tracking_number: phone, tracking_extension: extension } : {})
    },
    lead_source: { channel: "paid", lead_type: type, google_lead_id: leadId },
    ...(Array.isArray(c.notificationRoleIds) && c.notificationRoleIds.length ? { notification_target_role_ids: c.notificationRoleIds.map(text) } : {})
  } };
}

function conversationFields(row: Obj) {
  const v = object(row.localServicesLeadConversation);
  const call = object(v.phoneCallDetails), message = object(v.messageDetails);
  return {
    id: digits(v.id) || digits(text(v.resourceName).split("/").pop()), leadId: digits(text(v.lead).split("/").pop()),
    channel: text(v.conversationChannel), participant: text(v.participantType), at: text(v.eventDateTime),
    durationSeconds: Math.round(Number(call.callDurationMillis || 0) / 1000), recordingUrl: text(call.callRecordingUrl),
    text: text(message.text).slice(0, 4000), attachments: (Array.isArray(message.attachmentUrls) ? message.attachmentUrls : []).length
  };
}
type Conversation = ReturnType<typeof conversationFields>;

const LEAD_QUERY = (since: string) => `SELECT local_services_lead.resource_name, local_services_lead.id, local_services_lead.lead_type, local_services_lead.category_id, local_services_lead.service_id, local_services_lead.contact_details, local_services_lead.lead_status, local_services_lead.creation_date_time, local_services_lead.locale, local_services_lead.lead_charged, local_services_lead.credit_details.credit_state, local_services_lead.lead_feedback_submitted, local_services_lead.note.description, local_services_lead.campaign FROM local_services_lead WHERE local_services_lead.creation_date_time >= '${since}' ORDER BY local_services_lead.creation_date_time ASC LIMIT ${LEAD_BATCH}`;
const CONVERSATION_QUERY = (since: string) => `SELECT local_services_lead_conversation.resource_name, local_services_lead_conversation.id, local_services_lead_conversation.conversation_channel, local_services_lead_conversation.participant_type, local_services_lead_conversation.lead, local_services_lead_conversation.event_date_time, local_services_lead_conversation.phone_call_details.call_duration_millis, local_services_lead_conversation.phone_call_details.call_recording_url, local_services_lead_conversation.message_details.text, local_services_lead_conversation.message_details.attachment_urls FROM local_services_lead_conversation WHERE local_services_lead_conversation.event_date_time >= '${since}' ORDER BY local_services_lead_conversation.event_date_time ASC LIMIT ${CONVERSATION_BATCH}`;
const safeDate = (value: string) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value : "";

async function saveCursor(org: string, customerId: string, patch: Obj) {
  const found = await read(org, CURSOR_KIND, customerId);
  const { id: _id, revision, ...rest } = found || {};
  await save(org, CURSOR_KIND, customerId, { ...rest, ...patch }, found ? Number(revision) : 0);
}

async function projectForLead(org: string, customerId: string, leadId: string) {
  const delivery = await leadDeliveryRecord(org, lsaSource(customerId), leadId);
  return delivery?.state === "imported" ? text(delivery.project_id) : "";
}

/** Keeps a call's recording in the lead's project library and lists it in the project's "Call recordings" audio field. */
async function keepRecording(org: string, projectId: string, recording: { bytes: Buffer; contentType: string }, conversation: Conversation) {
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

async function processConversation(org: string, c: Obj, client: AdsClient, customerId: string, conversation: Conversation, projectId: string) {
  const key = `${customerId}:${conversation.id}`;
  const prior = await read(org, CONVERSATION_KIND, key);
  if (prior?.state === "done" || prior?.state === "recording_failed") return "seen";
  if (!prior) {
    const { emitWorkEvent } = await import("../work/engine.js");
    await emitWorkEvent({ organization_id: org, branch_id: text(c.branchId) || "default", project_id: projectId, type: "lead.conversation", idempotency_key: `lead.conversation:google_lsa:${conversation.id}`,
      payload: { source: LSA_PROVIDER, connection_id: GOOGLE_ADS_KEY, google_lead_id: conversation.leadId, conversation_id: conversation.id, channel: conversation.channel, participant: conversation.participant,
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

async function sendFeedback(org: string, c: Obj, client: AdsClient) {
  const settings = { ...DEFAULT_FEEDBACK, ...object(c.feedback) };
  if (!settings.enabled) return 0;
  const { listEventRecords } = await import("../work/storage.js");
  const { readDocument } = await import("../platform/storage.js");
  const cursor = text(c.feedbackCursor) || now();
  const accounts = (Array.isArray(c.accounts) ? c.accounts : []).map(object);
  const events = (await listEventRecords(org, { type_prefix: "opportunity.", limit: 200 }) as Obj[])
    .filter(e => ["opportunity.won", "opportunity.lost"].includes(text(e.type)) && text(e.created_at) > cursor).sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)));
  let sent = 0, last = cursor;
  for (const event of events) {
    last = text(event.created_at);
    const project = object(object(await readDocument(org, "projects", text(event.project_id)).catch(() => null))?.data);
    const source = object(project.lead_source), fields = object(source.provider_fields);
    if (text(source.provider) !== LSA_PROVIDER || text(source.connection_id) !== GOOGLE_ADS_KEY) continue;
    const account = accounts.find(a => text(a.customerId) === digits(fields.customer_id));
    const leadId = digits(source.external_id), resource = text(fields.resource_name);
    if (!account || !leadId || !resource || await read(org, FEEDBACK_KIND, `${text(account.customerId)}:${leadId}`)) continue;
    const outcome = object(text(event.type) === "opportunity.won" ? settings.won : settings.lost), answer = text(outcome.answer);
    const satisfied = answer === "VERY_SATISFIED" || answer === "SATISFIED", dissatisfied = answer === "DISSATISFIED" || answer === "VERY_DISSATISFIED";
    const reason = text(outcome.reason) || (satisfied ? "OTHER_SATISFIED_REASON" : "OTHER_DISSATISFIED_REASON"), comment = text(outcome.comment);
    const body: Obj = { surveyAnswer: answer,
      ...(satisfied ? { surveySatisfied: { surveySatisfiedReason: reason, ...(comment ? { otherReasonComment: comment } : {}) } } : {}),
      ...(dissatisfied ? { surveyDissatisfied: { surveyDissatisfiedReason: reason, ...(comment ? { otherReasonComment: comment } : {}) } } : {}) };
    const key = `${text(account.customerId)}:${leadId}`, base = { event: text(event.type), body, projectId: text(event.project_id) };
    // Recorded before the call: feedback is sent at most once per lead, even if the answer is lost.
    await save(org, FEEDBACK_KIND, key, { ...base, state: "sending", at: now() }, 0);
    try {
      const result = await client.feedback({ customerId: text(account.customerId), loginCustomerId: text(account.loginCustomerId) }, resource, body);
      await save(org, FEEDBACK_KIND, key, { ...base, state: "sent", creditIssuanceDecision: text(result.creditIssuanceDecision), at: now() });
      sent++;
    } catch (error) {
      await save(org, FEEDBACK_KIND, key, { ...base, state: "failed", reason: safeMessage(error), at: now() });
    }
  }
  if (last !== cursor) await saveConnection(org, { feedbackCursor: last });
  return sent;
}

type Counts = { leads: number; skipped: number; conversations: number; recordings: number; feedback: number };

/** New leads, then conversations, then recordings to retry, for one Ads account. */
async function pollAccount(org: string, c: Obj, client: AdsClient, account: Obj, counts: Counts) {
  const customerId = digits(account.customerId), ads: AdsAccount = { customerId, loginCustomerId: text(account.loginCustomerId) };
  const source = lsaSource(customerId);
  const cursor = (await read(org, CURSOR_KIND, customerId)) || {};
  const start = safeDate(text(cursor.start)) || googleDateTime(new Date(Date.parse(text(c.connectedAt) || now()) - Number(c.backfillDays ?? 7) * 86_400_000));
  if (!cursor.start) await saveCursor(org, customerId, { start });
  // Leads, oldest first; the cursor commits after each lead's intake outcome is durable.
  let leadCursor = safeDate(text(cursor.leadCursor)) || start, leadsCaughtUp = true;
  const leadRows = await client.search(ads, LEAD_QUERY(leadCursor));
  if (leadRows.length >= LEAD_BATCH) leadsCaughtUp = false;
  for (const row of leadRows) {
    const mapped = mapLead(row, c, customerId);
    const created = safeDate(text(object(row.localServicesLead).creationDateTime));
    if (!mapped.leadId) continue;
    const identity = { source_id: source, external_id: mapped.leadId, connection_id: GOOGLE_ADS_KEY, branch_id: text(c.branchId) || "default" };
    // The cursor is inclusive, so the newest lead is read again on the next poll: a lead already passed over is not
    // counted (or recorded) twice.
    if (mapped.skip) { if (!(await leadDeliveryRecord(org, source, mapped.leadId))) { await recordLeadRejection(org, identity, mapped.reason); counts.skipped++; } }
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
    if (created && created > leadCursor) { leadCursor = created; await saveCursor(org, customerId, { leadCursor }); }
  }
  // Conversations, for leads that were imported. Until the leads are caught up, a conversation may belong to a lead
  // that has not arrived yet, so conversations wait for the next poll.
  let conversationCursor = safeDate(text(cursor.conversationCursor)) || start;
  for (const row of leadsCaughtUp ? await client.search(ads, CONVERSATION_QUERY(conversationCursor)) : []) {
    const conversation = conversationFields(row);
    if (!conversation.id || !conversation.leadId) continue;
    const projectId = await projectForLead(org, customerId, conversation.leadId);
    if (!projectId) {
      // Its lead is being taken in now: try again next poll. Otherwise it was never imported (from before the window,
      // wiped out, or refused) and its conversations are passed over.
      if ((await leadDeliveryRecord(org, source, conversation.leadId))?.state === "processing") break;
    } else {
      const outcome = await processConversation(org, c, client, customerId, conversation, projectId);
      if (outcome !== "seen") counts.conversations++;
      if (outcome === "recording") counts.recordings++;
    }
    const at = safeDate(conversation.at);
    if (at && at > conversationCursor) { conversationCursor = at; await saveCursor(org, customerId, { conversationCursor }); }
  }
  // Recordings that failed before, when their wait is over.
  for (const pending of (await list(org, CONVERSATION_KIND)).filter(p => text(p.id).startsWith(`${customerId}:`) && p.state === "recording_pending" && text(p.nextAt) <= now()).slice(0, 10)) {
    if (await processConversation(org, c, client, customerId, pending.conversation as Conversation, text(pending.projectId)) === "recording") counts.recordings++;
  }
}

/** One poll of the connection: each chosen Ads account in turn, then feedback. */
export async function pollConnection(org: string) {
  return runPlatformTask(`google-ads:${org}`, 0, async () => {
    const c = await current(org);
    const accounts = (Array.isArray(c?.accounts) ? c!.accounts : []).map(object);
    if (!c || c.lsaEnabled !== true || c.status !== "active" || !accounts.length) return { skipped: true };
    const stored = object(c.counts);
    const counts: Counts = { leads: Number(stored.leads || 0), skipped: Number(stored.skipped || 0), conversations: Number(stored.conversations || 0), recordings: Number(stored.recordings || 0), feedback: Number(stored.feedback || 0) };
    // Explorer access allows a few thousand operations a day across every organization, so the default is every 15 minutes.
    const pollMs = Math.max(5, Number(c.pollMinutes || 15)) * 60_000;
    try {
      const ctx = await backgroundAuthContext(org, text(c.owner));
      await authorizeLeadImport(ctx, text(c.branchId) || "default");
      const client = clientFor(org, c);
      for (const account of accounts) await pollAccount(org, c, client, account, counts);
      counts.feedback += await sendFeedback(org, (await current(org)) || c, client);
      await saveConnection(org, { counts, lastPollAt: now(), lastError: "", failures: 0, nextPollAt: new Date(Date.now() + pollMs).toISOString() });
      return { skipped: false, counts };
    } catch (error) {
      const failures = Number(c.failures || 0) + 1;
      await saveConnection(org, { counts, lastPollAt: now(), lastError: safeMessage(error), failures, nextPollAt: new Date(Date.now() + Math.min(6 * 3_600_000, pollMs * 2 ** Math.min(failures, 6))).toISOString() });
      return { skipped: false, error: safeMessage(error) };
    }
  });
}

/** The worker lane: due connections across organizations, a few per tick. */
export async function googleAdsTick() {
  const rows = await db().prepare(`SELECT organization_id,value_json FROM integration_objects WHERE kind='${GOOGLE_ADS_KIND}' ORDER BY updated_at`).all();
  const due = rows.map(r => ({ org: String(r.organization_id), value: object(JSON.parse(String(r.value_json))) }))
    .filter(r => r.value.lsaEnabled === true && r.value.status === "active" && text(r.value.nextPollAt) <= now()).slice(0, 5);
  for (const row of due) await pollConnection(row.org).catch(() => undefined);
}

export async function pollNow(ctx: PlatformAuthContext) {
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  const result = await pollConnection(ctx.orgId);
  return { result: result.ran ? result.value : { busy: true }, connection: await publicConnection(ctx.orgId, await requireConnection(ctx.orgId)) };
}

// ── Lead forms (Google's webhook delivery) ────────────────────────────────────

const CONTACT_COLUMNS = new Set(["FULL_NAME", "FIRST_NAME", "LAST_NAME", "EMAIL", "WORK_EMAIL", "PHONE_NUMBER", "WORK_PHONE", "PHONE_NUMBER_VERIFIED", "STREET_ADDRESS", "CITY", "REGION", "POSTAL_CODE", "COUNTRY"]);
const formDelivery = z.object({
  lead_id: z.string().trim().min(1).max(200),
  google_key: z.string().max(500).default(""),
  user_column_data: z.array(z.object({ column_id: z.string().max(200).default(""), column_name: z.string().max(500).optional(), string_value: z.string().max(5000).default("") }).passthrough()).max(200).default([]),
  is_test: z.boolean().optional(),
  form_id: z.union([z.number(), z.string()]).optional(), campaign_id: z.union([z.number(), z.string()]).optional(),
  adgroup_id: z.union([z.number(), z.string()]).optional(), creative_id: z.union([z.number(), z.string()]).optional(), asset_group_id: z.union([z.number(), z.string()]).optional(),
  gcl_id: z.string().max(500).optional(), api_version: z.string().max(40).optional(), lead_submit_time: z.string().max(80).optional(), lead_source: z.string().max(80).optional(), lead_stage: z.string().max(200).optional()
}).passthrough();

/** Maps a lead form delivery (column ids are Google's; questions of your own keep their label). */
export function mapFormLead(delivery: z.infer<typeof formDelivery>, c: Obj): ImportedLead {
  const answer = (...ids: string[]) => { for (const id of ids) { const v = delivery.user_column_data.find(d => d.column_id === id)?.string_value; if (text(v)) return text(v); } return ""; };
  const name = answer("FULL_NAME") || [answer("FIRST_NAME"), answer("LAST_NAME")].filter(Boolean).join(" ");
  const email = answer("EMAIL", "WORK_EMAIL"), phone = answer("PHONE_NUMBER", "WORK_PHONE");
  const address = [answer("STREET_ADDRESS"), answer("CITY"), [answer("REGION"), answer("POSTAL_CODE")].filter(Boolean).join(" "), answer("COUNTRY")].filter(Boolean).join(", ");
  const others = delivery.user_column_data.filter(d => !CONTACT_COLUMNS.has(d.column_id) && text(d.string_value));
  const answers = Object.fromEntries(delivery.user_column_data.filter(d => text(d.string_value)).map(d => [d.column_id || text(d.column_name), text(d.string_value).slice(0, 2000)]));
  const id = (v: unknown) => text(v);
  return {
    external_id: delivery.lead_id, source_id: "google-ads:form", branch_id: text(c.branchId) || "default", source_kind: "connection_lead",
    connection_id: GOOGLE_ADS_KEY, provider: FORM_PROVIDER, address: address.slice(0, 2000),
    title: name || email || phone || "Google Ads lead",
    summary: ["Google Ads lead form", ...others.map(d => `${text(d.column_name) || words(d.column_id.toLowerCase())}: ${text(d.string_value)}`)].join("\n").slice(0, 10000),
    contacts: [{ name: name.slice(0, 300), email: email.slice(0, 500), phones: phone ? [phone.slice(0, 80)] : [] }],
    provider_fields: { form_id: id(delivery.form_id), campaign_id: id(delivery.campaign_id), adgroup_id: id(delivery.adgroup_id), creative_id: id(delivery.creative_id),
      asset_group_id: id(delivery.asset_group_id), gclid: text(delivery.gcl_id), submitted_at: text(delivery.lead_submit_time), lead_source: text(delivery.lead_source), answers },
    lead_source: { channel: "paid", lead_type: "form", utm_source: "google", ...(text(delivery.gcl_id) ? { gclid: text(delivery.gcl_id) } : {}), google_lead_id: delivery.lead_id },
    ...(Array.isArray(c.notificationRoleIds) && c.notificationRoleIds.length ? { notification_target_role_ids: c.notificationRoleIds.map(text) } : {})
  };
}

const sameKey = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); };

/**
 * POST /v1/integrations/google-ads/lead-forms/:hookId. No session: the URL names the connection and the key in the body
 * proves the delivery is the advertiser's. Google retries a 5xx and gives up on a 4xx, so a lead that can be taken in
 * later answers 5xx and one that never can answers 4xx. Test deliveries (Google Ads' "Send test data") are noted and
 * make no lead.
 */
export async function receiveLeadForm(hookId: string, raw: string) {
  const hook = /^gaf_[A-Za-z0-9_-]{20,40}$/.test(hookId) ? await read(SYSTEM_ORG, HOOK_KIND, hookId) : null;
  if (!hook) throw notFound("google_ads_form_hook", "Unknown lead form address.");
  const org = text(hook.org), c = await current(org), forms = object(c?.forms);
  if (!c || text(forms.hookId) !== hookId) throw notFound("google_ads_form_hook", "Unknown lead form address.");
  let parsed: z.infer<typeof formDelivery>;
  try { parsed = formDelivery.parse(JSON.parse(raw)); } catch { throw badRequest("google_ads_form_payload", "Expected a Google Ads lead form delivery."); }
  const stored = await secrets(org, FORM_SECRET, FORM_VAULT).catch(() => ({} as Obj));
  if (!sameKey(parsed.google_key, text(stored.key))) throw forbidden("google_ads_form_key", "The key does not match. Copy the key from FirstMate into the lead form in Google Ads.");
  if (forms.enabled !== true || !(await isCapabilityEnabled(org, CAPABILITY).catch(() => false))) throw forbidden("google_ads_forms_off", "Lead forms are turned off in FirstMate.");
  if (parsed.is_test === true) { await saveConnection(org, { forms: { ...forms, lastTestAt: now() } }); return {}; }
  try {
    await authorizeLeadImport(await backgroundAuthContext(org, text(c.owner)), text(c.branchId) || "default");
  } catch (error) {
    await saveConnection(org, { forms: { ...forms, lastError: "The person who connected Google Ads can no longer import leads. Reconnect it as someone who can." } });
    throw error;
  }
  let duplicate = false;
  try {
    duplicate = (await importLead(org, mapFormLead(parsed, c))).duplicate === true;
  } catch (error) {
    const code = text(object(error).code);
    if (code === "lead_processing") throw conflict("lead_processing", "This lead is being taken in. Retry later.");
    if (error instanceof z.ZodError) {
      await recordLeadRejection(org, { source_id: "google-ads:form", external_id: parsed.lead_id, connection_id: GOOGLE_ADS_KEY, branch_id: text(c.branchId) || "default" }, "The lead form sent no name, email, phone or address.", "failed");
      return {};
    }
    throw error;
  }
  const latest = object((await current(org))?.forms);
  if (duplicate) return {};
  const counts = object((await current(org))?.counts);
  await saveConnection(org, { forms: { ...latest, lastReceivedAt: now(), lastError: "" }, counts: { ...counts, formLeads: Number(counts.formLeads || 0) + 1 } });
  return {};
}

/** Dev hosts: sends a sample lead form delivery through the same path Google's would take, with the real key. */
export async function sendSampleForm(ctx: PlatformAuthContext) {
  if (!samplesAllowed()) throw forbidden("google_ads_samples", "Sample leads are for development hosts.");
  const c = await requireConnection(ctx.orgId);
  await authorizeLeadImport(ctx, text(c.branchId) || "default");
  const hookId = text(object(c.forms).hookId);
  if (!hookId || object(c.forms).enabled !== true) throw conflict("google_ads_forms_off", "Turn on lead forms first.");
  const key = text((await secrets(ctx.orgId, FORM_SECRET, FORM_VAULT)).key);
  await receiveLeadForm(hookId, JSON.stringify({ ...sampleLeadForm(`sample-${randomBytes(6).toString("hex")}`), google_key: key }));
  return publicConnection(ctx.orgId, await requireConnection(ctx.orgId));
}

/** For the lead sources tile (leads/sources.ts): what this connection brings in, without credentials. */
export async function leadSourceItems(ctx: PlatformAuthContext) {
  const c = await current(ctx.orgId);
  if (!c) return [];
  const counts = object(c.counts), forms = object(c.forms), items = [];
  const signIn = c.mode !== "sample" && (!c.authorizedAt || c.status === "authorizing");
  if (c.mode !== "google" || c.authorizedAt || c.status === "authorizing")
    items.push({ id: "lsa", name: "Local Services leads", sample: c.mode === "sample",
      status: c.lastError ? "attention" : signIn || c.status === "choose_accounts" ? "setup" : c.lsaEnabled ? "active" : "paused",
      detail: c.lastError || `${Number(counts.leads || 0)} leads imported` });
  if (forms.hookId)
    items.push({ id: "forms", name: "Lead forms", status: forms.lastError ? "attention" : forms.enabled ? "active" : "paused", detail: text(forms.lastError) || `${Number(counts.formLeads || 0)} leads received` });
  return items;
}
